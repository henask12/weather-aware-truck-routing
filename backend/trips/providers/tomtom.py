"""TomTom Routing API v1 (truck mode) and Search API v2.

Uses the v1 "TomTom Maps" endpoints: the newer Orbis routing only supports cars.
Docs: https://docs.tomtom.com/routing-api/documentation/tomtom-maps/common-routing-parameters
"""

from __future__ import annotations

import itertools
from collections import Counter
from collections.abc import Sequence
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import quote

import httpx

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

BASE_URL = "https://api.tomtom.com"


class TomTomProvider:
    name = "tomtom"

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
        stops = [origin, *via, destination]
        locations = ":".join(f"{lat},{lon}" for lat, lon in stops)
        params: dict[str, str] = {
            "key": self.api_key,
            "travelMode": "truck",
            "vehicleCommercial": "true",
            "vehicleWeight": str(round(gross_weight_kg)),
            "routeType": "shortest" if shortest else "fastest",
            "traffic": "true",
            "instructionsType": "coded",
            "routeRepresentation": "polyline",
            # TomTom only offers alternatives between two locations.
            "maxAlternatives": "0" if via else str(alternatives),
        }
        # departAt must not be in the past; within a minute of now, "now" is the same thing.
        if departure > datetime.now(timezone.utc) + timedelta(minutes=1):
            params["departAt"] = departure.isoformat(timespec="seconds")
        else:
            params["departAt"] = "now"
        url = f"{BASE_URL}/routing/1/calculateRoute/{locations}/json"
        response = await provider_get(client, url, params, "TomTom routing")
        if response.status_code == 400 and "NO_ROUTE_FOUND" in response.text:
            raise NoRouteFound("TomTom found no truck route between these places")
        raise_for_provider_status(response, "TomTom routing")
        return parse_routes(response.json())

    async def geocode(self, client: httpx.AsyncClient, query: str, limit: int = 5) -> list[Place]:
        url = f"{BASE_URL}/search/2/search/{quote(query, safe='')}.json"
        params = {
            "key": self.api_key,
            "limit": str(limit),
            "typeahead": "true",
            "language": "en-US",
        }
        response = await provider_get(client, url, params, "TomTom search")
        raise_for_provider_status(response, "TomTom search")
        return parse_geocode(response.json())


def parse_routes(payload: dict[str, Any]) -> list[ProviderRoute]:
    routes = payload.get("routes") or []
    if not routes:
        raise NoRouteFound("TomTom found no truck route between these places")
    return [_parse_route(route) for route in routes]


def _parse_route(route: dict[str, Any]) -> ProviderRoute:
    # Guidance point indices refer to the legs' points concatenated in order.
    points: list[LatLon] = [
        (p["latitude"], p["longitude"]) for leg in route.get("legs", []) for p in leg["points"]
    ]
    if len(points) < 2:
        raise ProviderError("TomTom returned a route without a usable shape")
    last = len(points) - 1
    total_s = float(route.get("summary", {}).get("travelTimeInSeconds", 0))

    # Cumulative (point index, seconds) marks from the guidance, bracketed by both ends.
    instructions = route.get("guidance", {}).get("instructions", [])
    marks: dict[int, float] = {0: 0.0, last: total_s}
    road_lengths: Counter[str] = Counter()
    for current, following in zip(instructions, [*instructions[1:], None], strict=True):
        index = current.get("pointIndex")
        if index is not None and 0 < index < last:
            marks[index] = float(current.get("travelTimeInSeconds", 0))
        numbers = current.get("roadNumbers") or []
        if numbers and following is not None:
            length = following.get("routeOffsetInMeters", 0) - current.get("routeOffsetInMeters", 0)
            road_lengths[numbers[0]] += max(length, 0)

    ordered = sorted(marks.items())
    spans = [
        Span(index, max(next_time - time, 0.0))
        for (index, time), (_, next_time) in itertools.pairwise(ordered)
    ]
    return ProviderRoute(
        points=tuple(points),
        spans=merge_spans(spans, last_index=last),
        road_names=top_road_names(road_lengths),
    )


def parse_geocode(payload: dict[str, Any]) -> list[Place]:
    places = []
    for result in payload.get("results", []):
        position = result.get("position")
        if not position:
            continue
        address = result.get("address", {})
        label = address.get("freeformAddress", "")
        # "Denver, CO" is clear on its own; elsewhere add the country ("Nairobi, Kenya").
        country = address.get("country", "")
        if address.get("countryCode") != "US" and country and country not in label:
            label = f"{label}, {country}" if label else country
        places.append(Place(lat=position["lat"], lon=position["lon"], label=_dedupe(label)))
    return places


def _dedupe(label: str) -> str:
    """Drop a part that repeats the one before it: "Nairobi, Nairobi, Kenya" -> "Nairobi, Kenya"."""
    parts: list[str] = []
    for part in (p.strip() for p in label.split(",")):
        if part and (not parts or part.casefold() != parts[-1].casefold()):
            parts.append(part)
    return ", ".join(parts)
