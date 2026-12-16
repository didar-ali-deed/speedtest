# SpeedTest

A lightweight, browser-based internet speed and network diagnostics application built with **FastAPI**, streaming HTTP endpoints, and vanilla JavaScript.

The application measures download throughput, upload throughput, HTTP request latency, an approximate jitter value, and failed HTTP probes.

## Features

- Live download and upload throughput readings.
- Median HTTP request round-trip time.
- Approximate jitter based on differences between consecutive successful HTTP latency samples.
- Failed HTTP probe percentage.
- Streaming downloads and streamed upload handling.
- Configurable, bounded download and upload limits.
- Per-IP rate limits through SlowAPI.
- Recent test history stored locally in the browser.
- Shareable test summaries and CSV history export.
- Responsive dark interface.
- Docker support and GitHub Actions tests.

## Technology

| Layer | Technology |
|---|---|
| Backend | Python, FastAPI |
| ASGI server | Uvicorn |
| Rate limiting | SlowAPI |
| Frontend | HTML, CSS, vanilla JavaScript |
| API tests | Pytest, FastAPI TestClient |
| Container | Docker |

## Run locally

### Windows PowerShell

```powershell
git clone https://github.com/didar-ali-deed/speedtest.git
cd speedtest

py -3.11 -m venv .venv
.\.venv\Scripts\Activate.ps1

python -m pip install --upgrade pip
pip install -r requirements-dev.txt

uvicorn main:app --reload
```

### Linux / macOS

```bash
git clone https://github.com/didar-ali-deed/speedtest.git
cd speedtest

python3.11 -m venv .venv
source .venv/bin/activate

python -m pip install --upgrade pip
pip install -r requirements-dev.txt

uvicorn main:app --reload
```

Open [http://127.0.0.1:8000](http://127.0.0.1:8000).

FastAPI's interactive API documentation is available at [http://127.0.0.1:8000/docs](http://127.0.0.1:8000/docs), and the health endpoint is [http://127.0.0.1:8000/health](http://127.0.0.1:8000/health).

## Run with Docker

```bash
docker build -t speedtest .
docker run --rm -p 8000:8000 speedtest
```

For a deployment behind a reverse proxy, set `FORWARDED_ALLOW_IPS` to the exact trusted proxy IP addresses or networks. The container defaults to `127.0.0.1` and intentionally does **not** trust forwarded headers from every source. Do not set this value to `*` on an application exposed to untrusted networks.

Example:

```bash
docker run --rm -p 8000:8000 \
  -e FORWARDED_ALLOW_IPS="127.0.0.1,172.20.0.10" \
  speedtest
```

Replace the example addresses with the actual trusted proxy addresses in your deployment.

## Configuration

| Environment variable | Default | Allowed range | Purpose |
|---|---:|---:|---|
| `MAX_DOWNLOAD_MB` | `200` | 1–200 | Maximum download size accepted by the endpoint, in MiB |
| `MAX_UPLOAD_BYTES` | `16777216` | 1 KiB–64 MiB | Maximum accepted upload request size |
| `FORWARDED_ALLOW_IPS` | `127.0.0.1` in Docker | Trusted proxy IPs/networks | Controls which proxies Uvicorn trusts for forwarded client headers |

Invalid numeric limit values stop application startup instead of silently accepting unsafe settings.

## API endpoints

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/` | Serves the web interface |
| `GET` | `/health` | Lightweight health check |
| `GET` | `/config` | Returns bounded transfer limits used by the browser |
| `GET` | `/ping` | HTTP latency probe |
| `GET` | `/download?mb=100` | Streams the requested number of MiB |
| `POST` | `/upload` | Receives an upload and returns the number of bytes read |

Per-client rate limits are 120 requests per minute for `/ping` and `/download`, and 600 requests per minute for `/upload`. These limits are intended to support normal measurement traffic while constraining repeated requests.

The download endpoint defaults to 100 MiB per request. The frontend uses four concurrent download streams for an eight-second measurement window. The upload test uses two concurrent workers and a 16 MiB request payload per worker by default; the actual request size adapts down to the configured server limit.

## Measurement methodology and limitations

These measurements are useful for comparing connections under similar conditions, but they are not a substitute for a controlled network benchmark.

- **HTTP latency is not ICMP ping.** The browser measures the round-trip time of HTTP requests to the application's server. The result includes browser, connection, network and server overhead.
- **Jitter is an estimate.** It is calculated as the average absolute difference between consecutive successful HTTP latency samples. It is not a standards-based one-way packet-delay measurement.
- **Failed probes are not packet loss.** The displayed percentage counts failed HTTP requests. Browsers use TCP for these requests, which can hide lower-level packet retransmissions.
- **Download throughput** is calculated from bytes read from the streamed HTTP response during the measurement window.
- **Upload throughput** uses browser-reported XHR upload progress during the measurement window. When an upload request completes, the client also validates that the server confirms the full request body. An unfinished request at the end of the window can still contribute its reported transfer progress, which avoids reporting zero throughput on slow connections.
- Results depend on server bandwidth, server load, geographic distance, browser performance, Wi-Fi conditions, VPNs, and other traffic on the connection.
- This repository currently has one test-server deployment. Selecting between geographic test servers requires deploying additional regional instances and adding a server-discovery mechanism.

## Test history and privacy

The browser stores up to ten recent results in its local storage. History is kept on the current browser/device; it is not written to a database by this application. The interface provides controls to clear the history or export it as CSV.

Sharing a result uses the browser's native share facility when available, otherwise it copies the summary to the clipboard. No analytics or third-party tracking service is included by this project.

## Tests

Install development dependencies and run:

```bash
python -m pytest -q
node --check static/app.js
```

GitHub Actions runs the API tests and JavaScript syntax check on pushes and pull requests.

## Resource and deployment considerations

The download and upload endpoints consume server bandwidth by design. Before making the service publicly available:

- Deploy it on infrastructure with sufficient bandwidth and an explicit usage budget.
- Keep the request size and per-IP rate limits enabled. SlowAPI's default in-memory rate-limit storage is process-local; use a shared storage backend such as Redis if you deploy multiple workers or replicas.
- Configure trusted proxy IPs correctly so per-IP rate limiting uses the real client address.
- Monitor bandwidth, concurrency, error rates and server resource usage.
- Consider additional global concurrency and abuse controls for a public deployment.

