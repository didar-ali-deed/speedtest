import os
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from slowapi.util import get_remote_address

BASE_DIR = Path(__file__).parent
CHUNK = os.urandom(1024 * 1024)  # 1 MiB of incompressible data, generated once

MAX_DOWNLOAD_MB_HARD_LIMIT = 200
MAX_UPLOAD_BYTES_HARD_LIMIT = 64 * 1024 * 1024


def bounded_env_int(
    name: str,
    default: int,
    *,
    minimum: int,
    maximum: int,
) -> int:
    """Read an integer environment setting and enforce safe bounds."""
    raw_value = os.getenv(name, str(default))
    try:
        value = int(raw_value)
    except ValueError as exc:
        raise RuntimeError(f"{name} must be an integer") from exc

    if not minimum <= value <= maximum:
        raise RuntimeError(
            f"{name} must be between {minimum} and {maximum}"
        )
    return value


MAX_DOWNLOAD_MB = bounded_env_int(
    "MAX_DOWNLOAD_MB",
    200,
    minimum=1,
    maximum=MAX_DOWNLOAD_MB_HARD_LIMIT,
)
MAX_UPLOAD_BYTES = bounded_env_int(
    "MAX_UPLOAD_BYTES",
    16 * 1024 * 1024,
    minimum=1024,
    maximum=MAX_UPLOAD_BYTES_HARD_LIMIT,
)
DEFAULT_DOWNLOAD_MB = min(100, MAX_DOWNLOAD_MB)

NO_CACHE = {
    "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0, no-transform",
    "Pragma": "no-cache",
    "X-Content-Type-Options": "nosniff",
}

limiter = Limiter(key_func=get_remote_address)
app = FastAPI(title="Speed Test")
app.mount("/static", StaticFiles(directory=BASE_DIR / "static"), name="static")
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)


@app.get("/")
async def index() -> FileResponse:
    return FileResponse(BASE_DIR / "static" / "index.html", headers=NO_CACHE)


@app.get("/health")
async def health() -> JSONResponse:
    """Lightweight health check for deployment platforms and monitors."""
    return JSONResponse({"status": "ok"})


@app.get("/config")
async def config() -> JSONResponse:
    """Expose bounded test limits so the browser respects server settings."""
    return JSONResponse(
        {
            "default_download_mb": DEFAULT_DOWNLOAD_MB,
            "max_download_mb": MAX_DOWNLOAD_MB,
            "max_upload_bytes": MAX_UPLOAD_BYTES,
        },
        headers=NO_CACHE,
    )


@app.get("/ping")
@limiter.limit("120/minute")
async def ping(request: Request) -> JSONResponse:
    return JSONResponse({"ok": True}, headers=NO_CACHE)


@app.get("/download")
@limiter.limit("120/minute")
async def download(
    request: Request,
    mb: int = Query(DEFAULT_DOWNLOAD_MB, ge=1, le=MAX_DOWNLOAD_MB),
) -> StreamingResponse:
    async def stream():
        for _ in range(mb):
            yield CHUNK

    headers = {
        **NO_CACHE,
        "Content-Length": str(mb * len(CHUNK)),
    }
    return StreamingResponse(
        stream(),
        media_type="application/octet-stream",
        headers=headers,
    )


@app.post("/upload")
@limiter.limit("600/minute")
async def upload(request: Request) -> JSONResponse:
    # Reject oversized requests before consuming their body when the client
    # supplies Content-Length. The streamed check below remains authoritative
    # for requests without that header or with chunked transfer encoding.
    content_length = request.headers.get("content-length")
    if content_length is not None:
        try:
            declared_length = int(content_length)
        except ValueError as exc:
            raise HTTPException(
                status_code=400,
                detail="Invalid Content-Length header",
            ) from exc

        if declared_length < 0:
            raise HTTPException(
                status_code=400,
                detail="Invalid Content-Length header",
            )
        if declared_length > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail="Payload too large")

    received = 0
    async for chunk in request.stream():
        received += len(chunk)
        if received > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail="Payload too large")

    return JSONResponse({"received": received}, headers=NO_CACHE)
