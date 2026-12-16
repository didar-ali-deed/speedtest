import os
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from slowapi.util import get_remote_address

BASE_DIR = Path(__file__).parent
CHUNK = os.urandom(1024 * 1024)  # 1 MiB of incompressible data, generated once
MAX_DOWNLOAD_MB = 200
MAX_UPLOAD_BYTES = 64 * 1024 * 1024
NO_CACHE = {
    "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
    "Pragma": "no-cache",
}

limiter = Limiter(key_func=get_remote_address)
app = FastAPI(title="Speed Test")
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)


@app.get("/")
async def index() -> FileResponse:
    return FileResponse(BASE_DIR / "static" / "index.html", headers=NO_CACHE)


@app.get("/ping")
@limiter.limit("120/minute")
async def ping(request: Request) -> JSONResponse:
    return JSONResponse({"ok": True}, headers=NO_CACHE)


@app.get("/download")
@limiter.limit("60/minute")
async def download(
    request: Request,
    mb: int = Query(100, ge=1, le=MAX_DOWNLOAD_MB),
) -> StreamingResponse:
    async def stream():
        for _ in range(mb):
            yield CHUNK

    headers = {**NO_CACHE, "Content-Length": str(mb * len(CHUNK))}
    return StreamingResponse(stream(), media_type="application/octet-stream", headers=headers)


@app.post("/upload")
@limiter.limit("300/minute")
async def upload(request: Request) -> JSONResponse:
    received = 0
    async for chunk in request.stream():
        received += len(chunk)
        if received > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail="Payload too large")
    return JSONResponse({"received": received}, headers=NO_CACHE)
