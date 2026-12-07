"""What the app needs from a routing/geocoding provider, and the errors providers can raise."""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Protocol

import httpx

from trips.domain.geo import LatLon
from trips.domain.sampling import Span


@dataclass(frozen=True)
class Place:
    lat: float
    lon: float
    label: str


@dataclass(frozen=True)
class ProviderRoute:
    points: tuple[LatLon, ...]
    spans: tuple[Span, ...]
    road_names: tuple[str, ...]  # main highways, longest first


class RoutingProvider(Protocol):
    name: str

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
    ) -> list[ProviderRoute]: ...

    async def geocode(
        self, client: httpx.AsyncClient, query: str, limit: int = 5
    ) -> list[Place]: ...


class ProviderError(Exception):
    """A provider failed. `code` and `status` become the API's error response."""

    code = "provider_error"
    status = 502

    def __init__(self, detail: str):
        super().__init__(detail)
        self.detail = detail


class ProviderNotConfigured(ProviderError):
    code = "provider_not_configured"
    status = 503


class ProviderAuthError(ProviderError):
    code = "provider_auth"
    status = 502


class ProviderRateLimited(ProviderError):
    code = "rate_limited"
    status = 503


class ProviderUnavailable(ProviderError):
    code = "provider_unavailable"
    status = 502


class NoRouteFound(ProviderError):
    code = "no_route"
    status = 422


async def provider_get(
    client: httpx.AsyncClient, url: str, params: dict[str, Any], provider: str
) -> httpx.Response:
    """GET that turns network failures into ProviderUnavailable instead of a 500."""
    try:
        return await client.get(url, params=params)
    except httpx.TimeoutException:
        raise ProviderUnavailable(f"{provider} timed out") from None
    except httpx.HTTPError as exc:
        raise ProviderUnavailable(f"{provider} could not be reached") from exc


def raise_for_provider_status(response: httpx.Response, provider: str) -> None:
    """Translate HTTP failures into ProviderErrors with a readable detail."""
    status = response.status_code
    if status < 400:
        return
    if status in (401, 403):
        raise ProviderAuthError(f"{provider} rejected the API key (HTTP {status})")
    if status == 429:
        raise ProviderRateLimited(f"{provider} rate limit reached, try again shortly")
    if status >= 500:
        raise ProviderUnavailable(f"{provider} is unavailable (HTTP {status})")
    raise ProviderError(f"{provider} returned HTTP {status}: {response.text[:300]}")


def top_road_names(lengths: Counter[str], limit: int = 2) -> tuple[str, ...]:
    return tuple(name for name, _ in lengths.most_common(limit))


def merge_spans(spans: list[Span], last_index: int) -> tuple[Span, ...]:
    """Make spans valid for build_timeline: start at 0, strictly increasing starts, and none
    starting at the final point (its time is folded into the span before it)."""
    merged: list[Span] = []
    for span in sorted(spans, key=lambda s: s.start_index):
        at_end = span.start_index >= last_index
        if merged and (at_end or span.start_index <= merged[-1].start_index):
            previous = merged[-1]
            merged[-1] = Span(previous.start_index, previous.duration_s + span.duration_s)
        else:
            merged.append(Span(0 if at_end else span.start_index, span.duration_s))
    if not merged:
        return (Span(0, 0.0),)
    if merged[0].start_index != 0:
        merged.insert(0, Span(0, 0.0))
    return tuple(merged)
