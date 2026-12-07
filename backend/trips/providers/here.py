"""HERE Routing API v8 (truck mode) and HERE Geocoding & Search v1.

Docs: https://docs.here.com/routing/docs/routing-v8-truck-routing
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence
from datetime import datetime
from typing import Any

import httpx

from trips.domain import polyline
from trips.domain.geo import LatLon
from trips.domain.sampling import Span

from .base import (
    NoRouteFound,
    Place,
    ProviderError,
    ProviderRoute,
    merge_spans,
    provider_get,
    raise_for_provider_status,
    top_road_names,
)

ROUTES_URL = "https://router.hereapi.com/v8/routes"
GEOCODE_URL = "https://geocode.search.hereapi.com/v1/geocode"


class HereProvider:
    name = "here"

    def __init__(self, api_key: str):
        self.api_key = api_key

    async def routes(
        self,
        client: httpx.AsyncClient,
        origin: LatLon,
        destination: LatLon,
        *,
        departure: datetime,
        gross_weight_kg: float,
        alternatives: int = 2,
        via: Sequence[LatLon] = (),
        shortest: bool = False,
    ) -> list[ProviderRoute]:
        params: dict[str, str | list[str]] = {
            "transportMode": "truck",
            "origin": f"{origin[0]},{origin[1]}",
            "destination": f"{destination[0]},{destination[1]}",
            "return": "polyline,summary",
            # Spans break at road changes, which gives per-stretch drive times for ETAs.
            "spans": "names,routeNumbers,length,duration",
            "alternatives": str(alternatives),
            "departureTime": departure.isoformat(timespec="seconds"),
            "vehicle[grossWeight]": str(round(gross_weight_kg)),
            "vehicle[currentWeight]": str(round(gross_weight_kg)),
            "apiKey": self.api_key,
        }
        if via:
            params["via"] = [f"{lat},{lon}!passThrough=true" for lat, lon in via]
        if shortest:
            params["routingMode"] = "short"
        response = await provider_get(client, ROUTES_URL, params, "HERE routing")
        raise_for_provider_status(response, "HERE routing")
        return parse_routes(response.json())

    async def geocode(self, client: httpx.AsyncClient, query: str, limit: int = 5) -> list[Place]:
        params = {
            "q": query,
            "in": "countryCode:USA,CAN",
            "limit": str(limit),
            "lang": "en-US",
            "apiKey": self.api_key,
        }
        response = await provider_get(client, GEOCODE_URL, params, "HERE geocoding")
        raise_for_provider_status(response, "HERE geocoding")
        return parse_geocode(response.json())


def parse_routes(payload: dict[str, Any]) -> list[ProviderRoute]:
    routes = payload.get("routes") or []
    if not routes:
        notices = "; ".join(n.get("title", "") for n in payload.get("notices", []))
        raise NoRouteFound(f"HERE found no truck route{': ' + notices if notices else ''}")
    return [_parse_route(route) for route in routes]


def _parse_route(route: dict[str, Any]) -> ProviderRoute:
    points: list[LatLon] = []
    spans: list[Span] = []
    road_lengths: Counter[str] = Counter()

    for section in route.get("sections", []):
        section_points = polyline.decode(section["polyline"])
        if not section_points:
            continue
        # Consecutive sections share their boundary point; keep it once.
        if points and section_points[0] == points[-1]:
            base = len(points) - 1
            points.extend(section_points[1:])
        else:
            base = len(points)
            points.extend(section_points)

        section_spans = section.get("spans") or []
        if section_spans and all("duration" in s for s in section_spans):
            for span in section_spans:
                spans.append(Span(base + span["offset"], float(span["duration"])))
                numbers = [n["value"] for n in span.get("routeNumbers", []) if n.get("value")]
                if numbers:
                    road_lengths[numbers[0]] += span.get("length", 0)
        else:
            spans.append(Span(base, float(section.get("summary", {}).get("duration", 0))))

    if len(points) < 2:
        raise ProviderError("HERE returned a route without a usable shape")
    return ProviderRoute(
        points=tuple(points),
        spans=merge_spans(spans, last_index=len(points) - 1),
        road_names=top_road_names(road_lengths),
    )


def parse_geocode(payload: dict[str, Any]) -> list[Place]:
    places = []
    for item in payload.get("items", []):
        position = item.get("position")
        if not position:
            continue
        label = item.get("address", {}).get("label") or item.get("title", "")
        places.append(Place(lat=position["lat"], lon=position["lng"], label=label))
    return places
