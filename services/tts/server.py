"""fiato TTS (https://huggingface.co/cfahlgren1/fiato) as an OpenAI-style speech endpoint.

POST /v1/audio/speech {"input": str, "voice": "F1"|"M1", "speed": float, "response_format": "opus"|"wav"|"pcm"}
  opus -> Ogg Opus, 48 kHz stereo (what Discord plays without re-encoding)
  wav  -> 24 kHz mono 16-bit WAV
  pcm  -> raw 48 kHz stereo s16le

Mirrors the model's own browser worker: dizione phonemizes, ONNX Runtime synthesizes.
"""

import io
import json
import os
import re
import threading

import numpy as np
import onnxruntime as ort
import soundfile as sf
from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

MODEL_DIR = os.environ.get("FIATO_DIR", "/models/fiato")
os.environ.setdefault("DIZIONE_DATA", os.path.join(MODEL_DIR, "phonemizer"))
import dizione  # noqa: E402  (reads DIZIONE_DATA at import)

PEAK = 0.99
config = json.load(open(os.path.join(MODEL_DIR, "config.json")))
vocab, expressions = config["vocab"], config["expressions"]
voices = config["voices"]
expression_re = re.compile("(" + "|".join(re.escape(e) for e in expressions) + ")")
opts = ort.SessionOptions()
opts.intra_op_num_threads = int(os.environ.get("TTS_THREADS", "2"))
session = ort.InferenceSession(os.path.join(MODEL_DIR, "onnx/model.onnx"), opts, providers=["CPUExecutionProvider"])
lock = threading.Lock()

ABBREVIATION = re.compile(r"(?:\b(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|etc)|\b[A-Z])\.$", re.I)
SPLIT = re.compile(r"(?:(?<=[.!?…])|(?<=[.!?…][\"')\]]))\s+(?=[\"'(\[]?[A-Z0-9])")


def sentences(text: str) -> list[str]:
    parts, current = [], ""
    for piece in SPLIT.split(re.sub(r"\s+", " ", text).strip()):
        current = f"{current} {piece}" if current else piece
        if not ABBREVIATION.search(current):
            parts.append(current)
            current = ""
    if current:
        parts.append(current)
    return parts


def finished(sentence: str) -> str:
    words = sentence.split(" ")
    last = len(words) - 1
    while last > 0 and words[last] in expressions:
        last -= 1
    if words[last] in expressions:
        return sentence
    return sentence if re.search(r"[.!?…,;:][\"')\]]*$", words[last]) else sentence + "."


def phonemize(text: str):
    ids, stress, spoken = [vocab["<bos>"]], [0], False
    for part in expression_re.split(text):
        if part in expressions:
            ids.append(vocab[part])
            stress.append(0)
        elif any(word for mark, words in dizione.pieces(part) if not mark for word in words):
            result = dizione.phonemize(part)
            ids += list(result.ids[1:-1])
            stress += list(result.stress[1:-1])
            spoken = True
    if not spoken:
        return None
    return ids + [vocab["<eos>"]], stress + [0]


def synthesize(text: str, voice: int, speed: float, pitch_shift: float = 0.0) -> np.ndarray:
    chunks = []
    for sentence in sentences(text):
        phones = phonemize(finished(sentence))
        if phones is None:
            continue
        ids, stress = phones
        if len(ids) > config["model"]["max_tokens"]:
            raise HTTPException(400, "sentence too long")
        feeds = {
            "tokens": np.array([ids], dtype=np.int64),
            "stress": np.array([stress], dtype=np.int64),
            "voice": np.array([voice], dtype=np.int64),
            "speed": np.array([speed], dtype=np.float32),
            "pitch_shift": np.array([pitch_shift], dtype=np.float32),
            "pitch_range": np.array([1.0], dtype=np.float32),
        }
        with lock:
            chunks.append(session.run(["audio"], feeds)[0].reshape(-1))
    if not chunks:
        raise HTTPException(400, "nothing to read")
    audio = np.concatenate(chunks).astype(np.float32)
    loudest = float(np.max(np.abs(audio))) if audio.size else 0.0
    if loudest > PEAK:
        audio *= PEAK / loudest
    return audio


def to_48k_stereo(audio24: np.ndarray) -> np.ndarray:
    # 24 kHz -> 48 kHz by linear interpolation; good enough for speech.
    n = audio24.shape[0]
    x = np.arange(n * 2) / 2.0
    up = np.interp(x, np.arange(n), audio24).astype(np.float32)
    return np.stack([up, up], axis=1)


class Speech(BaseModel):
    input: str
    voice: str = "F1"
    speed: float = 1.0
    pitch_shift: float = Field(default=0.0, ge=-0.7, le=0.7)
    response_format: str = "opus"
    model: str | None = None


app = FastAPI()


@app.get("/health")
def health():
    return {"status": "ok", "voices": voices}


@app.post("/v1/audio/speech")
def speech(req: Speech):
    if req.voice not in voices:
        raise HTTPException(400, f"voice must be one of {voices}")
    audio = synthesize(req.input, voices.index(req.voice), max(0.5, min(2.0, req.speed)), req.pitch_shift)
    buf = io.BytesIO()
    if req.response_format == "wav":
        sf.write(buf, audio, config["sample_rate"], format="WAV", subtype="PCM_16")
        return Response(buf.getvalue(), media_type="audio/wav")
    stereo = to_48k_stereo(audio)
    if req.response_format == "pcm":
        pcm = (np.clip(stereo, -1, 1) * 32767).astype("<i2").tobytes()
        return Response(pcm, media_type="audio/pcm")
    sf.write(buf, stereo, 48000, format="OGG", subtype="OPUS")
    return Response(buf.getvalue(), media_type="audio/ogg")


if __name__ == "__main__":
    # One dual-stack socket: Railway private networking is IPv6, Docker port maps are IPv4.
    import socket

    import uvicorn

    sock = socket.socket(socket.AF_INET6, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
    sock.bind(("::", int(os.environ.get("PORT", "8000"))))
    uvicorn.run(app, fd=sock.fileno(), log_level="info")
