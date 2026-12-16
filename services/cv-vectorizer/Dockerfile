FROM python:3.12-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 \
    libglib2.0-0 \
    libgomp1 \
    wget \
  && rm -rf /var/lib/apt/lists/*

RUN pip install --no-cache-dir uv

COPY pyproject.toml ./
RUN uv sync --no-dev

# Pre-warm RapidOCR ONNX models during image build so runtime startup is offline & fast
RUN uv run python -c "from rapidocr_onnxruntime import RapidOCR; RapidOCR()"

COPY app ./app

EXPOSE 8100

CMD ["uv", "run", "--no-dev", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8100"]
