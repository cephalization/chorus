# syntax=docker/dockerfile:1
FROM ghcr.io/astral-sh/uv:0.9.9-python3.12-bookworm-slim
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy FIATO_DIR=/models/fiato
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY download.py server.py ./
RUN uv run --no-sync python download.py
# Fail the build if the model can't load or synthesize.
RUN uv run --no-sync python -c "import server; a = server.synthesize('Hello there.', 0, 1.0); assert a.size > 1000, a.size; print('tts ok', a.size)"
EXPOSE 8000
CMD ["uv", "run", "--no-sync", "python", "server.py"]
