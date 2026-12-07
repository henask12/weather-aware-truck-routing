import asyncio
import json
import logging
from datetime import datetime, timedelta, timezone

import httpx
import pytest
import respx
from tenacity import wait_none

from trips.domain import polyline
from trips.domain.sampling import Span, build_timeline
from trips.providers.base import (
    NoRouteFound,
    ProviderAuthError,
    ProviderRateLimited,
    ProviderUnavailable,
    merge_spans,
)
from trips.providers.gemini import API_URL as GEMINI_URL
from trips.providers.gemini import GeminiBriefer, parse_text
from trips.providers.here import GEOCODE_URL, ROUTES_URL, HereProvider
from trips.providers.openmeteo import FORECAST_URL, OpenMeteoProvider
from trips.providers.tomtom import BASE_URL, TomTomProvider

DEPARTURE = datetime.now(timezone.utc) + timedelta(days=1)


def run(coro):
    async def wrapper():
        async with httpx.AsyncClient() as client:
            return await coro(client)

    return asyncio.run(wrapper())


# --- shared helpers -----------------------------------------------------------------------


def test_merge_spans_makes_any_span_list_valid():
    spans = [Span(5, 10), Span(0, 20), Span(5, 1), Span(9, 4)]
    assert merge_spans(spans, last_index=9) == (Span(0, 20), Span(5, 15))
    assert merge_spans([Span(3, 7)], last_index=9) == (Span(0, 0), Span(3, 7))
    assert merge_spans([], last_index=9) == (Span(0, 0),)


# --- HERE ------------------------------------------------------------------------------------

SECTION_1 = [(40.0, -105.0), (40.0, -104.5), (40.0, -104.0)]
SECTION_2 = [(40.0, -104.0), (40.5, -103.5), (41.0, -103.0)]


def here_payload():
    return {
        "routes": [
            {
                "sections": [
                    {
                        "polyline": polyline.encode(SECTION_1),
                        "summary": {"duration": 3000},
                        "spans": [
                            {
                                "offset": 0,
                                "duration": 1000,
                                "length": 40000,
                                "routeNumbers": [{"value": "US-6"}],
                            },
                            {
                                "offset": 1,
                                "duration": 2000,
                                "length": 42000,
                                "routeNumbers": [{"value": "I-76"}],
                            },
                        ],
                    },
                    {
                        "polyline": polyline.encode(SECTION_2),
                        "summary": {"duration": 4000},
                        "spans": [
                            {
                                "offset": 0,
                                "duration": 4000,
                                "length": 120000,
                                "routeNumbers": [{"value": "I-76"}],
                            },
                        ],
                    },
                ]
            }
        ]
    }


@respx.mock
def test_here_routes_request_and_parse():
    route = respx.get(ROUTES_URL).mock(return_value=httpx.Response(200, json=here_payload()))
    routes = run(
        lambda c: HereProvider("k").routes(
            c, (40.0, -105.0), (41.0, -103.0), departure=DEPARTURE, gross_weight_kg=36000.4
        )
    )
    params = route.calls.last.request.url.params
    assert params["transportMode"] == "truck"
    assert params["alternatives"] == "2"
    assert params["vehicle[grossWeight]"] == "36000"
    assert "duration" in params["spans"]

    (parsed,) = routes
    assert len(parsed.points) == 5  # the shared boundary point is kept once
    assert parsed.spans == (Span(0, 1000), Span(1, 2000), Span(2, 4000))
    assert parsed.road_names == ("I-76", "US-6")
    assert build_timeline(parsed.points, parsed.spans).duration_s == 7000


@respx.mock
def test_here_via_and_shortest_mode():
    route = respx.get(ROUTES_URL).mock(return_value=httpx.Response(200, json=here_payload()))
    run(
        lambda c: HereProvider("k").routes(
            c,
            (40.0, -105.0),
            (41.0, -103.0),
            departure=DEPARTURE,
            gross_weight_kg=1,
            alternatives=0,
            via=[(40.5, -104.0), (40.8, -103.5)],
            shortest=True,
        )
    )
    params = route.calls.last.request.url.params
    assert params.get_list("via") == [
        "40.5,-104.0!passThrough=true",
        "40.8,-103.5!passThrough=true",
    ]
    assert params["routingMode"] == "short"


@respx.mock
@pytest.mark.parametrize(
    ("status", "error"),
    [(401, ProviderAuthError), (429, ProviderRateLimited), (503, ProviderUnavailable)],
)
def test_here_http_errors(status, error):
    respx.get(ROUTES_URL).mock(return_value=httpx.Response(status, json={}))
    with pytest.raises(error):
        run(
            lambda c: HereProvider("k").routes(
                c, (40, -105), (41, -103), departure=DEPARTURE, gross_weight_kg=1
            )
        )


@respx.mock
def test_here_no_route():
    respx.get(ROUTES_URL).mock(
        return_value=httpx.Response(200, json={"routes": [], "notices": [{"title": "No road"}]})
    )
    with pytest.raises(NoRouteFound, match="No road"):
        run(
            lambda c: HereProvider("k").routes(
                c, (40, -105), (41, -103), departure=DEPARTURE, gross_weight_kg=1
            )
        )


@respx.mock
def test_here_geocode():
    respx.get(GEOCODE_URL).mock(
        return_value=httpx.Response(
            200,
            json={
                "items": [
                    {
                        "title": "Denver",
                        "address": {"label": "Denver, CO, United States"},
                        "position": {"lat": 39.74, "lng": -104.99},
                    }
                ]
            },
        )
    )
    (place,) = run(lambda c: HereProvider("k").geocode(c, "denver"))
    assert (place.lat, place.lon, place.label) == (39.74, -104.99, "Denver, CO, United States")


# --- TomTom ----------------------------------------------------------------------------------


def tomtom_payload():
    points = [{"latitude": 40.0, "longitude": -105.0 + i * 0.1} for i in range(21)]
    return {
        "routes": [
            {
                "summary": {"travelTimeInSeconds": 3000},
                "legs": [{"points": points}],
                "guidance": {
                    "instructions": [
                        {
                            "pointIndex": 0,
                            "travelTimeInSeconds": 0,
                            "routeOffsetInMeters": 0,
                            "roadNumbers": ["US-6"],
                        },
                        {
                            "pointIndex": 10,
                            "travelTimeInSeconds": 1000,
                            "routeOffsetInMeters": 5000,
                            "roadNumbers": ["I-80"],
                        },
                        {
                            "pointIndex": 20,
                            "travelTimeInSeconds": 3000,
                            "routeOffsetInMeters": 20000,
                        },
                    ]
                },
            }
        ]
    }


@respx.mock
def test_tomtom_routes_request_and_parse():
    route = respx.get(url__startswith=f"{BASE_URL}/routing/1/calculateRoute/").mock(
        return_value=httpx.Response(200, json=tomtom_payload())
    )
    (parsed,) = run(
        lambda c: TomTomProvider("k").routes(
            c, (40.0, -105.0), (40.0, -103.0), departure=DEPARTURE, gross_weight_kg=36000
        )
    )
    request = route.calls.last.request
    assert "/40.0,-105.0:40.0,-103.0/json" in request.url.path
    assert request.url.params["travelMode"] == "truck"
    assert request.url.params["maxAlternatives"] == "2"
    assert request.url.params["departAt"] != "now"

    assert len(parsed.points) == 21
    assert parsed.spans == (Span(0, 1000), Span(10, 2000))
    assert parsed.road_names == ("I-80", "US-6")


@respx.mock
def test_the_api_key_in_request_urls_never_reaches_the_logs(caplog):
    respx.get(url__startswith=f"{BASE_URL}/routing/1/calculateRoute/").mock(
        return_value=httpx.Response(200, json=tomtom_payload())
    )
    caplog.set_level(logging.DEBUG)
    run(
        lambda c: TomTomProvider("secret-key-123").routes(
            c, (40.0, -105.0), (40.0, -103.0), departure=DEPARTURE, gross_weight_kg=36000
        )
    )
    assert "secret-key-123" not in caplog.text


@respx.mock
def test_tomtom_via_disables_alternatives_and_past_departure_means_now():
    route = respx.get(url__startswith=f"{BASE_URL}/routing/1/calculateRoute/").mock(
        return_value=httpx.Response(200, json=tomtom_payload())
    )
    run(
        lambda c: TomTomProvider("k").routes(
            c,
            (40.0, -105.0),
            (40.0, -103.0),
            departure=datetime.now(timezone.utc),
            gross_weight_kg=1,
            via=[(40.5, -104.0), (40.8, -103.5)],
        )
    )
    request = route.calls.last.request
    assert "/40.0,-105.0:40.5,-104.0:40.8,-103.5:40.0,-103.0/json" in request.url.path
    assert request.url.params["maxAlternatives"] == "0"
    assert request.url.params["departAt"] == "now"


@respx.mock
def test_tomtom_no_route():
    respx.get(url__startswith=f"{BASE_URL}/routing/1/calculateRoute/").mock(
        return_value=httpx.Response(400, json={"error": {"description": "NO_ROUTE_FOUND"}})
    )
    with pytest.raises(NoRouteFound):
        run(
            lambda c: TomTomProvider("k").routes(
                c, (40, -105), (41, -103), departure=DEPARTURE, gross_weight_kg=1
            )
        )


@respx.mock
def test_tomtom_geocode_encodes_the_query():
    route = respx.get(url__startswith=f"{BASE_URL}/search/2/search/").mock(
        return_value=httpx.Response(
            200,
            json={
                "results": [
                    {
                        "position": {"lat": 41.88, "lon": -87.63},
                        "address": {"freeformAddress": "Chicago, IL"},
                    }
                ]
            },
        )
    )
    (place,) = run(lambda c: TomTomProvider("k").geocode(c, "Chicago, IL"))
    assert "Chicago%2C%20IL.json" in str(route.calls.last.request.url)
    assert place.label == "Chicago, IL"


@respx.mock
def test_tomtom_geocode_searches_worldwide_and_names_the_country_outside_the_us():
    route = respx.get(url__startswith=f"{BASE_URL}/search/2/search/").mock(
        return_value=httpx.Response(
            200,
            json={
                "results": [
                    {
                        "position": {"lat": -1.29, "lon": 36.82},
                        "address": {
                            "freeformAddress": "Nairobi, Nairobi",
                            "country": "Kenya",
                            "countryCode": "KE",
                        },
                    },
                    {
                        "position": {"lat": 39.74, "lon": -104.99},
                        "address": {
                            "freeformAddress": "Denver, CO",
                            "country": "United States",
                            "countryCode": "US",
                        },
                    },
                ]
            },
        )
    )
    nairobi, denver = run(lambda c: TomTomProvider("k").geocode(c, "nairobi"))
    assert "countrySet" not in route.calls.last.request.url.params
    assert nairobi.label == "Nairobi, Kenya"
    assert denver.label == "Denver, CO"


# --- Open-Meteo ------------------------------------------------------------------------------

T0 = 1_765_000_800


def om_item(snow_unit="inch", snow=0.4):
    return {
        "hourly_units": {
            "wind_speed_10m": "mp/h",
            "wind_gusts_10m": "mp/h",
            "rain": "inch",
            "showers": "inch",
            "snowfall": snow_unit,
        },
        "hourly": {
            "time": [T0, T0 + 3600],
            "wind_speed_10m": [10.0, 20.0],
            "wind_gusts_10m": [15.0, None],
            "rain": [0.0, 0.1],
            "showers": [0.0, 0.0],
            "snowfall": [0.0, snow],
        },
    }


def fast_provider(**kwargs):
    return OpenMeteoProvider(retry_wait=wait_none(), **kwargs)


@respx.mock
def test_open_meteo_batches_and_parses():
    route = respx.get(FORECAST_URL).mock(
        side_effect=[
            httpx.Response(200, json=[om_item(), om_item()]),
            httpx.Response(200, json=om_item()),  # a single location comes back unwrapped
        ]
    )
    points = [(40.0, -105.0), (40.05, -105.0), (40.1, -105.0)]
    series = run(lambda c: fast_provider(batch_size=2).hourly(c, points, T0, 2))
    assert route.call_count == 2
    assert len(series) == 3
    params = route.calls[0].request.url.params
    assert params["latitude"] == "40.0000,40.0500"
    assert params["start_hour"] == "2025-12-06T06:00"
    assert params["end_hour"] == "2025-12-06T07:00"
    assert series[0].wind_mph == (10.0, 20.0)
    assert series[0].gust_mph == (15.0, None)


@respx.mock
def test_open_meteo_converts_reported_units():
    respx.get(FORECAST_URL).mock(
        return_value=httpx.Response(200, json=om_item(snow_unit="cm", snow=2.54))
    )
    (series,) = run(lambda c: fast_provider().hourly(c, [(40.0, -105.0)], T0, 2))
    assert series.snowfall_in[1] == pytest.approx(1.0)


@respx.mock
def test_open_meteo_retries_then_succeeds():
    route = respx.get(FORECAST_URL).mock(
        side_effect=[httpx.Response(503), httpx.Response(200, json=om_item())]
    )
    (series,) = run(lambda c: fast_provider().hourly(c, [(40.0, -105.0)], T0, 2))
    assert route.call_count == 2
    assert series is not None


@respx.mock
def test_open_meteo_outage_degrades_to_unknown():
    respx.get(FORECAST_URL).mock(return_value=httpx.Response(500))
    series = run(lambda c: fast_provider().hourly(c, [(40.0, -105.0), (41.0, -105.0)], T0, 2))
    assert series == [None, None]


@respx.mock
def test_open_meteo_rate_limit_is_raised():
    respx.get(FORECAST_URL).mock(return_value=httpx.Response(429))
    with pytest.raises(ProviderRateLimited):
        run(lambda c: fast_provider().hourly(c, [(40.0, -105.0)], T0, 2))


@respx.mock
def test_network_failures_become_provider_unavailable():
    respx.get(ROUTES_URL).mock(side_effect=httpx.ConnectError("unreachable"))
    with pytest.raises(ProviderUnavailable, match="could not be reached"):
        run(
            lambda c: HereProvider("k").routes(
                c, (40, -105), (41, -103), departure=DEPARTURE, gross_weight_kg=1
            )
        )

    respx.get(FORECAST_URL).mock(side_effect=httpx.ReadTimeout("slow"))
    with pytest.raises(ProviderUnavailable, match="timed out"):
        run(lambda c: fast_provider().timezone_at(c, (40.0, -105.0)))


# --- Gemini (trip briefing) -------------------------------------------------------------------


@respx.mock
def test_gemini_sends_the_facts_with_the_key_in_a_header():
    url = GEMINI_URL.format(model="test-model")
    route = respx.post(url).mock(
        return_value=httpx.Response(
            200, json={"candidates": [{"content": {"parts": [{"text": "Take route B. "}]}}]}
        )
    )
    text = run(lambda c: GeminiBriefer("secret", "test-model").brief(c, {"recommended_route": "B"}))
    request = route.calls.last.request
    assert text == "Take route B."
    assert request.headers["x-goog-api-key"] == "secret"
    assert "secret" not in str(request.url)
    body = json.loads(request.content)
    assert "Never invent" in body["systemInstruction"]["parts"][0]["text"]
    assert json.loads(body["contents"][0]["parts"][0]["text"]) == {"recommended_route": "B"}


def test_gemini_text_skips_thoughts_and_rejects_empty_answers():
    payload = {
        "candidates": [
            {"content": {"parts": [{"text": "thinking...", "thought": True}, {"text": "Brief."}]}}
        ]
    }
    assert parse_text(payload) == "Brief."
    with pytest.raises(ProviderUnavailable):
        parse_text({"candidates": []})


@respx.mock
def test_gemini_bad_key_is_an_auth_error():
    respx.post(GEMINI_URL.format(model="m")).mock(return_value=httpx.Response(403, json={}))
    with pytest.raises(ProviderAuthError):
        run(lambda c: GeminiBriefer("bad", "m").brief(c, {}))
