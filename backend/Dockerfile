FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

COPY requirements.txt .
RUN pip install -r requirements.txt

COPY . .

EXPOSE 8000

# Uvicorn workers so async views can fan out provider calls in parallel. Hosts such as Render
# pass the port to listen on in $PORT; 8000 otherwise (docker compose, local runs).
CMD gunicorn config.asgi:application -k uvicorn.workers.UvicornWorker \
    --bind 0.0.0.0:${PORT:-8000} --workers 2 --timeout 60
