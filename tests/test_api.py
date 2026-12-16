from fastapi.testclient import TestClient

from main import MAX_DOWNLOAD_MB, MAX_UPLOAD_BYTES, app

client = TestClient(app)


def test_health():
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_ping():
    response = client.get("/ping")
    assert response.status_code == 200
    assert response.json() == {"ok": True}
    assert "no-store" in response.headers["cache-control"]


def test_download_stream_size_and_headers():
    response = client.get("/download", params={"mb": 2})
    assert response.status_code == 200
    assert len(response.content) == 2 * 1024 * 1024
    assert response.headers["content-length"] == str(2 * 1024 * 1024)
    assert "no-store" in response.headers["cache-control"]


def test_download_rejects_zero():
    assert client.get("/download", params={"mb": 0}).status_code == 422


def test_download_cap():
    response = client.get("/download", params={"mb": MAX_DOWNLOAD_MB + 1})
    assert response.status_code == 422


def test_upload_counts_bytes():
    payload = b"x" * 1_000_000
    response = client.post("/upload", content=payload)
    assert response.status_code == 200
    assert response.json() == {"received": len(payload)}
    assert "no-store" in response.headers["cache-control"]


def test_upload_rejects_oversize():
    payload = b"x" * (MAX_UPLOAD_BYTES + 1)
    response = client.post("/upload", content=payload)
    assert response.status_code == 413
    assert response.json()["detail"] == "Payload too large"
