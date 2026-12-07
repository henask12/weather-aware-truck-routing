from rest_framework.test import APIClient


def test_health():
    response = APIClient().get("/api/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"
    assert response["Cache-Control"] == "no-store"


def test_openapi_schema_builds():
    response = APIClient().get("/api/schema/")
    assert response.status_code == 200
