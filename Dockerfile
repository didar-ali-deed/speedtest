FROM python:3.11-slim

WORKDIR /app
ENV PYTHONUNBUFFERED=1
# Trust only the local proxy by default. Set this to the exact trusted
# reverse-proxy IPs/networks in the deployment environment when necessary.
ENV FORWARDED_ALLOW_IPS=127.0.0.1

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .
RUN useradd -m app && chown -R app /app
USER app

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=2)"]
CMD ["sh", "-c", "exec uvicorn main:app --host 0.0.0.0 --port 8000 --proxy-headers --forwarded-allow-ips=${FORWARDED_ALLOW_IPS}"]
