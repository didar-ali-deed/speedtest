from fastapi.testclient import TestClient

from main import app

client = TestClient(app)


def test_ping():
    r = client.get("/ping")
    assert r.status_code == 200
    assert "no-store" in r.headers["cache-control"]


def test_download_size():
    r = client.get("/download", params={"mb": 2})
    assert len(r.content) == 2 * 1024 * 1024


def test_download_cap():
    assert client.get("/download", params={"mb": 9999}).status_code == 422


def test_upload_counts_bytes():
    r = client.post("/upload", content=b"x" * 1_000_000)
    assert r.json()["received"] == 1_000_000


def test_upload_rejects_oversize():
    r = client.post("/upload", content=b"x" * (64 * 1024 * 1024 + 1))
    assert r.status_code == 413
