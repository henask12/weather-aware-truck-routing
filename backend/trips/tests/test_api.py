import base64
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import numpy as np
import pytest
from rest_framework.test import APIClient

from trips.api import views
from trips.models import Plan
from trips.providers.base import NoRouteFound, Place, ProviderNotConfigured

from .fakes import DESTINATION, DIRECT, NORTH, ORIGIN, SOUTH, FakeRouting, FakeWeather

pytestmark = pytest.mark.django_db

TZ = "America/Denver"


def tomorrow_local(hour=6) -> str:
    local = datetime.now(ZoneInfo(TZ)) + timedelta(days=1)
    return local.replace(hour=hour, minute=0, second=0, microsecond=0).strftime("%Y-%m-%dT%H:%M")


def body(**overrides):
    data = {
        "origin": {"lat": ORIGIN[0], "lon": ORIGIN[1], "label": "Denver, CO"},
        "destination": {"lat": DESTINATION[0], "lon": DESTINATION[1], "label": "Goodland, KS"},
        "departure_local": tomorrow_local(),
        "timezone": TZ,
        "load_lb": 35_000,
        "interval_mi": 25,
    }
    data.update(overrides)
    return data


@pytest.fixture
def routing(monkeypatch):
    fake = FakeRouting(
        alternatives=[DIRECT, NORTH, SOUTH],
        places=[Place(39.74, -104.99, "Denver, CO, United States")],
    )
    monkeypatch.setattr(views, "get_routing_provider", lambda: fake)
    return fake


@pytest.fixture
def weather(monkeypatch):
    fake = FakeWeather()
    monkeypatch.setattr(views, "get_weather_provider", lambda: fake)
    return fake


@pytest.fixture
def client():
    return APIClient()


def test_health(client):
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"
    assert response["Cache-Control"] == "no-store"


def test_openapi_schema_builds(client):
    assert client.get("/api/schema/").status_code == 200


def test_create_and_fetch_a_plan(client, routing, weather):
    response = client.post("/api/plans", body(), format="json")
    assert response.status_code == 201, response.json()
    data = response.json()
    assert len(data["routes"]) == 3
    assert data["recommended_route_id"] in {"A", "B", "C"}
    assert data["request"]["timezone"] == TZ
    assert data["request"]["departure_local"] == tomorrow_local()
    assert "routing;dur=" in response["Server-Timing"]

    # The departure was entered in Denver time.
    expected = datetime.fromisoformat(tomorrow_local()).replace(tzinfo=ZoneInfo(TZ))
    assert data["departure"] == int(expected.timestamp())

    saved = client.get(f"/api/plans/{data['id']}")
    assert saved.status_code == 200
    assert saved.json()["routes"] == data["routes"]
    assert Plan.objects.count() == 1


def test_heatmap_is_computed_once_and_cached(client, routing, weather):
    plan_id = client.post("/api/plans", body(), format="json").json()["id"]
    first = client.get(f"/api/plans/{plan_id}/heatmap")
    assert first.status_code == 200
    assert "immutable" in first["Cache-Control"]
    data = first.json()
    risk = np.frombuffer(base64.b64decode(data["risk"]), dtype=np.uint8)
    assert risk.size == data["frames"] * data["cells"] == 49 * len(data["indices"])

    requested = len(weather.requested_points)
    second = client.get(f"/api/plans/{plan_id}/heatmap")
    assert second.json() == data
    assert len(weather.requested_points) == requested  # served from the saved plan


def test_large_responses_are_gzipped_for_clients_that_accept_it(client, routing, weather):
    plan_id = client.post("/api/plans", body(), format="json").json()["id"]
    plain = client.get(f"/api/plans/{plan_id}/heatmap")
    zipped = client.get(f"/api/plans/{plan_id}/heatmap", HTTP_ACCEPT_ENCODING="gzip")
    assert "Content-Encoding" not in plain
    assert zipped["Content-Encoding"] == "gzip"
    assert len(zipped.content) < len(plain.content) / 2


def test_unknown_plan_is_404(client):
    response = client.get("/api/plans/00000000-0000-0000-0000-000000000000")
    assert response.status_code == 404
    assert response.json()["error"] == "not_found"


@pytest.mark.parametrize(
    ("overrides", "field"),
    [
        ({"interval_mi": 30}, "interval_mi"),
        ({"load_lb": 0}, "load_lb"),
        ({"timezone": "Mars/Olympus"}, "timezone"),
        ({"departure_local": "tomorrow"}, "departure_local"),
        ({"departure_local": "2020-01-01T06:00"}, "departure_local"),
        ({"departure_local": tomorrow_local() + "+00:00"}, "departure_local"),
        ({"destination": {"lat": ORIGIN[0], "lon": ORIGIN[1]}}, "destination"),
        ({"origin": {"lat": 95, "lon": -0.12}}, "origin"),
    ],
)
def test_validation_errors(client, routing, weather, overrides, field):
    response = client.post("/api/plans", body(**overrides), format="json")
    assert response.status_code == 400
    data = response.json()
    assert data["error"] == "invalid_request"
    assert field in data["fields"]


def test_places_anywhere_in_the_world_are_accepted(client, routing, weather):
    london = {"lat": 51.5074, "lon": -0.1278, "label": "London, United Kingdom"}
    response = client.post("/api/plans", body(origin=london), format="json")
    assert response.status_code == 201


def test_departure_too_far_ahead(client, routing, weather):
    far = (datetime.now(ZoneInfo(TZ)) + timedelta(days=6)).strftime("%Y-%m-%dT%H:%M")
    response = client.post("/api/plans", body(departure_local=far), format="json")
    assert response.status_code == 400


def test_provider_errors_become_clear_responses(client, weather, monkeypatch):
    no_routes = FakeRouting(
        alternatives=[], fail_with=NoRouteFound("No truck route between these places")
    )
    monkeypatch.setattr(views, "get_routing_provider", lambda: no_routes)
    response = client.post("/api/plans", body(), format="json")
    assert response.status_code == 422
    assert response.json() == {"error": "no_route", "detail": "No truck route between these places"}


def test_missing_routing_key(client, weather, monkeypatch):
    def not_configured():
        raise ProviderNotConfigured("No routing API key is configured.")

    monkeypatch.setattr(views, "get_routing_provider", not_configured)
    response = client.post("/api/plans", body(), format="json")
    assert response.status_code == 503
    assert response.json()["error"] == "provider_not_configured"


def test_geocode(client, routing):
    response = client.get("/api/geocode", {"q": "  denver  "})
    assert response.status_code == 200
    assert response.json()["results"][0]["label"] == "Denver, CO, United States"
    assert client.get("/api/geocode", {"q": "de"}).status_code == 400


def test_timezone_lookup(client, weather):
    response = client.get("/api/timezone", {"lat": 39.74, "lon": -104.99})
    assert response.status_code == 200
    assert response.json()["timezone"] == "America/Denver"
    assert client.get("/api/timezone").status_code == 400


def test_openapi_schema_documents_every_endpoint():
    from drf_spectacular.generators import SchemaGenerator

    paths = SchemaGenerator().get_schema(request=None, public=True)["paths"]
    for path in (
        "/api/plans",
        "/api/plans/{plan_id}",
        "/api/plans/{plan_id}/heatmap",
        "/api/geocode",
        "/api/timezone",
        "/api/health",
    ):
        assert path in paths
    assert {p["name"] for p in paths["/api/timezone"]["get"]["parameters"]} == {"lat", "lon"}
