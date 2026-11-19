"""Fetch only the files the ONNX path needs, at a pinned revision."""

import os

from huggingface_hub import snapshot_download

snapshot_download(
    "cfahlgren1/fiato",
    revision=os.environ.get("FIATO_REVISION", "967de50b6a9ab673ef7de9f8f276fa93a8c0db81"),
    local_dir=os.environ.get("FIATO_DIR", "/models/fiato"),
    allow_patterns=["config.json", "onnx/*", "phonemizer/*"],
)
