import base64
import json
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import httpx
import numpy as np
import pytest
import respx
from rest_framework.test import APIClient

from trips.api import views
from trips.models import Plan
from trips.providers.base import NoRouteFound, Place, ProviderNotConfigured
from trips.providers.gemini import API_URL as GEMINI_URL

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


def test_rules_endpoint_serves_the_defaults(client):
    data = client.get("/api/rules").json()
    assert data["wind_mph"] == [25, 35, 45, 55]
    assert data["ranking"][0] == "no_travel_miles"


def test_configured_rules_score_plans_and_are_saved_with_them(client, routing, weather, settings):
    settings.RISK_RULES = {"wind_mph": [4, 10, 20, 30]}  # the fakes blow 5 mph: now Moderate
    data = client.post("/api/plans", body(), format="json").json()
    assert data["rules"]["wind_mph"] == [4, 10, 20, 30]
    assert client.get("/api/rules").json()["wind_mph"] == [4, 10, 20, 30]
    levels = {cp["level"] for route in data["routes"] for cp in route["checkpoints"]}
    assert "moderate" in levels


def test_stats_summarise_saved_plans(client, routing, weather):
    for _ in range(2):
        assert client.post("/api/plans", body(), format="json").status_code == 201
    stats = client.get("/api/stats").json()
    assert stats["total_plans"] == stats["sample"] == 2
    assert stats["per_day"][-1]["plans"] == 2 and len(stats["per_day"]) == 14
    assert stats["planning_ms"]["sample"] == 2 and stats["planning_ms"]["routing"]["p50"] >= 0
    assert sum(stats["recommended_worst_level"].values()) == 2
    assert stats["routes_found"] == {"3": 2}
    assert stats["top_trips"] == [
        {"origin": "Denver, CO", "destination": "Goodland, KS", "plans": 2}
    ]


def test_stats_are_cached_for_a_minute(client, routing, weather):
    assert client.get("/api/stats").json()["total_plans"] == 0
    client.post("/api/plans", body(), format="json")
    assert client.get("/api/stats").json()["total_plans"] == 0  # cached


def test_briefing_is_off_without_a_key(client, routing, weather):
    plan_id = client.post("/api/plans", body(), format="json").json()["id"]
    response = client.post(f"/api/plans/{plan_id}/briefing")
    assert response.status_code == 503
    assert response.json()["error"] == "provider_not_configured"
    assert client.get("/api/health").json()["features"] == {"briefing": False}


@respx.mock
def test_briefing_is_written_once_from_the_plan_facts(client, routing, weather, settings):
    settings.GEMINI_API_KEY = "k"
    settings.GEMINI_MODELS = ["m"]
    gemini = respx.post(GEMINI_URL.format(model="m")).mock(
        return_value=httpx.Response(
            200, json={"candidates": [{"content": {"parts": [{"text": "Take route A."}]}}]}
        )
    )
    plan_id = client.post("/api/plans", body(), format="json").json()["id"]
    first = client.post(f"/api/plans/{plan_id}/briefing").json()
    second = client.post(f"/api/plans/{plan_id}/briefing").json()
    assert first["text"] == second["text"] == "Take route A."
    assert first["model"] == "m"
    assert gemini.call_count == 1  # stored with the plan after the first time
    facts = gemini.calls.last.request.content.decode()
    assert "Denver, CO" in facts and "recommended_route" in facts
    assert client.get("/api/health").json()["features"] == {"briefing": True}


def gemini_says(text):
    return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": text}]}}]})


@respx.mock
def test_briefing_falls_back_when_a_model_is_rate_limited(client, routing, weather, settings):
    settings.GEMINI_API_KEY = "k"
    settings.GEMINI_MODELS = ["first", "retired", "third"]
    first = respx.post(GEMINI_URL.format(model="first")).mock(
        return_value=httpx.Response(429, json={})
    )
    retired = respx.post(GEMINI_URL.format(model="retired")).mock(
        return_value=httpx.Response(404, json={})
    )
    third = respx.post(GEMINI_URL.format(model="third")).mock(
        return_value=gemini_says("Take route A.")
    )

    plan_id = client.post("/api/plans", body(), format="json").json()["id"]
    briefing = client.post(f"/api/plans/{plan_id}/briefing").json()
    assert briefing["model"] == "third"
    assert (first.call_count, retired.call_count, third.call_count) == (1, 1, 1)

    # The rate-limited model cools down: the next plan's briefing skips it.
    other = client.post("/api/plans", body(load_lb=20000), format="json").json()["id"]
    assert client.post(f"/api/plans/{other}/briefing").json()["model"] == "third"
    assert first.call_count == 1


@respx.mock
def test_briefing_stops_at_a_rejected_key(client, routing, weather, settings):
    settings.GEMINI_API_KEY = "bad"
    settings.GEMINI_MODELS = ["a", "b"]
    a = respx.post(GEMINI_URL.format(model="a")).mock(return_value=httpx.Response(403, json={}))
    b = respx.post(GEMINI_URL.format(model="b")).mock(return_value=gemini_says("never"))
    plan_id = client.post("/api/plans", body(), format="json").json()["id"]
    response = client.post(f"/api/plans/{plan_id}/briefing")
    assert response.json()["error"] == "provider_auth"
    assert (a.call_count, b.call_count) == (1, 0)  # every model shares the key


@respx.mock
def test_briefing_says_try_again_when_every_model_is_busy(client, routing, weather, settings):
    settings.GEMINI_API_KEY = "k"
    settings.GEMINI_MODELS = ["a", "b"]
    for model in ("a", "b"):
        respx.post(GEMINI_URL.format(model=model)).mock(return_value=httpx.Response(429, json={}))
    plan_id = client.post("/api/plans", body(), format="json").json()["id"]
    response = client.post(f"/api/plans/{plan_id}/briefing")
    assert response.status_code == 503
    assert response["Retry-After"]
    assert response.json()["error"] == "rate_limited"
    assert "Try again in a minute" in response.json()["detail"]
    # Nothing was stored, so a later try can still succeed.
    respx.post(GEMINI_URL.format(model="a")).mock(return_value=gemini_says("Take route A."))
    assert client.post(f"/api/plans/{plan_id}/briefing").json()["text"] == "Take route A."


def stream_lines(response):
    lines = b"".join(response.streaming_content).splitlines()
    return [json.loads(line) for line in lines if line.strip()]  # skips the padding line


def test_plan_streams_its_stages_then_the_saved_plan(client, routing, weather):
    """The first chunk is blank padding, so proxies pass the progress lines on at once."""
    response = client.post(
        "/api/plans",
        body(),
        format="json",
        HTTP_ACCEPT="application/x-ndjson, application/json;q=0.9",
        HTTP_ACCEPT_ENCODING="gzip",
    )
    assert response.status_code == 200
    assert response["Content-Type"] == "application/x-ndjson"
    assert not response.has_header("Content-Encoding")  # gzip would hold the lines back
    lines = stream_lines(response)
    stages = [line["stage"] for line in lines if line["type"] == "progress"]
    assert stages == ["routing", "routes", "weather", "scoring"]
    assert lines[1]["message"].startswith("Found ")
    last = lines[-1]
    assert last["type"] == "plan" and "routing;dur=" in last["server_timing"]
    saved = client.get(f"/api/plans/{last['plan']['id']}").json()
    assert saved["recommended_route_id"] == last["plan"]["recommended_route_id"]


def test_plan_stream_ends_with_the_error(client, weather, monkeypatch):
    no_routes = FakeRouting(
        alternatives=[], fail_with=NoRouteFound("No truck route between these places")
    )
    monkeypatch.setattr(views, "get_routing_provider", lambda: no_routes)
    response = client.post("/api/plans", body(), format="json", HTTP_ACCEPT="application/x-ndjson")
    last = stream_lines(response)[-1]
    assert last == {
        "type": "error",
        "status": 422,
        "error": "no_route",
        "detail": "No truck route between these places",
    }


def test_plan_stream_still_validates_first(client, routing, weather):
    response = client.post(
        "/api/plans", body(load_lb=0), format="json", HTTP_ACCEPT="application/x-ndjson"
    )
    assert response.status_code == 400
    assert json.loads(response.content)["error"] == "invalid_request"  # one JSON line


def test_departure_options_load_after_the_plan_and_are_kept(client, routing, weather):
    plan = client.post("/api/plans", body(), format="json").json()
    assert "departure_options" not in plan  # not part of planning: it needs a longer forecast
    first = client.get(f"/api/plans/{plan['id']}/departures")
    options = first.json()["options"]
    assert [o["offset_h"] for o in options] == list(range(25))
    assert options[0]["departure"] == plan["departure"]
    assert options[0]["route_id"] == plan["recommended_route_id"]
    assert "immutable" in first["Cache-Control"]
    stored = Plan.objects.get(id=plan["id"]).departures
    assert stored == options


@respx.mock
def test_follow_up_questions_use_the_plan_facts_and_the_conversation(
    client, routing, weather, settings
):
    settings.GEMINI_API_KEY = "k"
    settings.GEMINI_MODELS = ["m"]
    gemini = respx.post(GEMINI_URL.format(model="m")).mock(
        return_value=gemini_says("Mile 40 at 9 AM.")
    )
    plan_id = client.post("/api/plans", body(), format="json").json()["id"]
    client.get(f"/api/plans/{plan_id}/departures")  # loaded by the page, so the AI can use it

    history = [{"question": "Which route?", "answer": "Route A."}] * 8
    response = client.post(
        f"/api/plans/{plan_id}/ask",
        {"question": "When is the worst part?", "history": history},
        format="json",
    )
    assert response.json() == {"answer": "Mile 40 at 9 AM.", "model": "m"}
    sent = json.loads(gemini.calls.last.request.content)
    texts = [c["parts"][0]["text"] for c in sent["contents"]]
    assert "departure_options" in texts[0] and "Denver, CO" in texts[0]
    assert texts[-1] == "When is the worst part?"
    assert len(sent["contents"]) == 2 + 6 * 2 + 1  # facts, ack, last 6 turns, question
    assert "only" in sent["systemInstruction"]["parts"][0]["text"]


def test_follow_up_questions_are_validated(client, routing, weather, settings):
    settings.GEMINI_API_KEY = "k"
    plan_id = client.post("/api/plans", body(), format="json").json()["id"]
    response = client.post(f"/api/plans/{plan_id}/ask", {"question": "x" * 301}, format="json")
    assert response.status_code == 400
    assert "question" in response.json()["fields"]
