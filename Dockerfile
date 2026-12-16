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
CMD ["sh", "-c", "exec uvicorn main:app --host 0.0.0.0 --port 8000 --proxy-headers --forwarded-allow-ips=${FORWARDED_ALLOW_IPS}"]
