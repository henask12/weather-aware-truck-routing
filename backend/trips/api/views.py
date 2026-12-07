from __future__ import annotations

import asyncio
import json
import logging
import queue
import threading
from collections.abc import Iterator
from typing import Any

import httpx
from asgiref.sync import async_to_sync
from django.conf import settings
from django.core.cache import cache
from django.http import StreamingHttpResponse
from django.shortcuts import get_object_or_404
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import OpenApiParameter, extend_schema, inline_serializer
from rest_framework import serializers, status
from rest_framework.exceptions import ValidationError
from rest_framework.renderers import JSONRenderer
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.settings import api_settings
from rest_framework.views import APIView

from trips.models import Plan
from trips.providers import get_briefers, get_routing_provider, get_weather_provider
from trips.providers.base import Place, ProviderError
from trips.services.briefing import answer_question, write_briefing
from trips.services.plans import (
    PlanRequest,
    build_departures,
    build_heatmap,
    create_plan,
    server_timing,
    summarize_plan,
)
from trips.services.rules import current_rules
from trips.services.stats import plan_stats

from .serializers import PlanRequestSerializer

GEOCODE_TTL_S = 24 * 3600
TIMEZONE_TTL_S = 30 * 24 * 3600
IMMUTABLE = "public, max-age=86400, immutable"
log = logging.getLogger(__name__)
STREAM_PADDING = 2048
STATS_CACHE_KEY = "stats:v1"
STATS_TTL_S = 60


def _plan_body(plan: Plan) -> dict:
    return {"id": str(plan.id), "created_at": plan.created_at.isoformat(), **plan.result}


class HealthView(APIView):
    """Liveness check for the uptime monitor and the frontend."""

    @extend_schema(
        responses=inline_serializer(
            name="Health",
            fields={
                "status": serializers.CharField(),
                "version": serializers.CharField(),
                "routing_provider": serializers.CharField(),
                "routing_configured": serializers.BooleanField(),
                "features": serializers.DictField(child=serializers.BooleanField()),
            },
        )
    )
    def get(self, request: Request) -> Response:
        return Response(
            {
                "status": "ok",
                "version": settings.SPECTACULAR_SETTINGS["VERSION"],
                "routing_provider": settings.ROUTING_PROVIDER,
                "routing_configured": bool(settings.ROUTING_API_KEY),
                "features": {"briefing": bool(settings.GEMINI_API_KEY)},
            },
            headers={"Cache-Control": "no-store"},
        )


class NDJSONRenderer(JSONRenderer):
    """Lets a client ask for the streamed plan (Accept: application/x-ndjson); a response
    rendered before streaming starts (a validation error, a throttle) is one JSON line."""

    media_type = "application/x-ndjson"
    format = "ndjson"


class PlanCreateView(APIView):
    """Plan a trip: 3 truck routes, weather risk at each checkpoint's ETA, and a ranking.
    With Accept: application/x-ndjson the stages stream as they happen, the plan last."""

    throttle_scope = "plans"
    renderer_classes = (*api_settings.DEFAULT_RENDERER_CLASSES, NDJSONRenderer)

    @extend_schema(request=PlanRequestSerializer, responses={201: OpenApiTypes.OBJECT})
    def post(self, request: Request) -> Response:
        serializer = PlanRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        plan_request = serializer.to_request()

        if "application/x-ndjson" in request.headers.get("Accept", ""):
            # Live progress: one JSON line per stage, then the plan (or an error) last.
            return StreamingHttpResponse(
                _stream_plan(plan_request),
                content_type="application/x-ndjson",
                headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
            )

        result, timings = async_to_sync(create_plan)(
            plan_request, get_routing_provider(), get_weather_provider()
        )
        plan = _save_plan(result, timings)
        response = Response(_plan_body(plan), status=status.HTTP_201_CREATED)
        response["Server-Timing"] = server_timing(timings)
        response["Cache-Control"] = "no-store"
        return response


def _save_plan(result: dict[str, Any], timings: dict[str, tuple[float, str]]) -> Plan:
    stage_ms = {name: ms for name, (ms, _) in timings.items()}
    return Plan.objects.create(
        request=result["request"], result=result, summary=summarize_plan(result, stage_ms)
    )


def _line(data: dict[str, Any]) -> bytes:
    return (json.dumps(data, separators=(",", ":")) + "\n").encode()


def _stream_plan(plan_request: PlanRequest) -> Iterator[bytes]:
    """Plan in a worker thread and pass its stage events on as they happen.

    The plan is saved here, after planning, and sent as the last line with its stage
    timings. A failure becomes a last line {"type": "error", "status", "error", "detail"},
    since the 200 status is already sent by then.
    """
    events: queue.Queue[tuple[str, Any]] = queue.Queue()

    def plan() -> None:
        try:
            outcome = asyncio.run(
                create_plan(
                    plan_request,
                    get_routing_provider(),
                    get_weather_provider(),
                    progress=lambda event: events.put(("progress", event)),
                )
            )
            events.put(("done", outcome))
        except Exception as exc:  # reported to the client below
            events.put(("error", exc))

    threading.Thread(target=plan, name="plan-stream", daemon=True).start()
    # Proxies (Vercel's rewrite to this API among them) hold a response's first few KB before
    # passing anything on; a blank line of padding gets the progress lines through as they
    # happen. Readers skip blank lines.
    yield b" " * STREAM_PADDING + b"\n"
    while True:
        kind, payload = events.get()
        if kind == "progress":
            yield _line({"type": "progress", **payload})
        elif kind == "error":
            if isinstance(payload, ProviderError):
                body = {"status": payload.status, "error": payload.code, "detail": payload.detail}
            else:
                log.exception("planning failed", exc_info=payload)
                body = {
                    "status": 500,
                    "error": "server_error",
                    "detail": "Planning failed. Try again.",
                }
            yield _line({"type": "error", **body})
            return
        else:
            result, timings = payload
            plan = _save_plan(result, timings)
            yield _line(
                {"type": "plan", "plan": _plan_body(plan), "server_timing": server_timing(timings)}
            )
            return


class PlanDetailView(APIView):
    """A saved plan, exactly as it was computed."""

    @extend_schema(responses=OpenApiTypes.OBJECT)
    def get(self, request: Request, plan_id: str) -> Response:
        plan = get_object_or_404(Plan, id=plan_id)
        return Response(_plan_body(plan), headers={"Cache-Control": IMMUTABLE})


class PlanHeatmapView(APIView):
    """Hourly corridor weather for hours 0-48 after departure, computed once per plan."""

    throttle_scope = "plans"

    @extend_schema(responses=OpenApiTypes.OBJECT)
    def get(self, request: Request, plan_id: str) -> Response:
        plan = get_object_or_404(Plan, id=plan_id)
        if plan.heatmap is None:
            plan.heatmap = async_to_sync(build_heatmap)(
                plan.result, plan.request["load_lb"], get_weather_provider()
            )
            plan.save(update_fields=["heatmap"])
        return Response(plan.heatmap, headers={"Cache-Control": IMMUTABLE})


class PlanDeparturesView(APIView):
    """The best route for each whole-hour departure over the next day, from the plan's own
    checkpoints (same routes, rules and drive times). Computed once per plan."""

    throttle_scope = "plans"

    @extend_schema(responses=OpenApiTypes.OBJECT)
    def get(self, request: Request, plan_id: str) -> Response:
        plan = get_object_or_404(Plan, id=plan_id)
        if plan.departures is None:
            plan.departures = async_to_sync(build_departures)(plan.result, get_weather_provider())
            plan.save(update_fields=["departures"])
        return Response({"options": plan.departures}, headers={"Cache-Control": IMMUTABLE})


class PlanBriefingView(APIView):
    """An AI-written briefing of a saved plan (written once, then stored with it). 503 with
    error "provider_not_configured" when no GEMINI_API_KEY is set."""

    throttle_scope = "briefing"

    @extend_schema(request=None, responses=OpenApiTypes.OBJECT)
    def post(self, request: Request, plan_id: str) -> Response:
        plan = get_object_or_404(Plan, id=plan_id)
        if plan.briefing is None:
            plan.briefing = async_to_sync(write_briefing)(get_briefers(), plan.result)
            plan.save(update_fields=["briefing"])
        return Response(plan.briefing)


class AskTurnSerializer(serializers.Serializer):
    question = serializers.CharField(max_length=300)
    answer = serializers.CharField(max_length=1500)


class AskSerializer(serializers.Serializer):
    question = serializers.CharField(max_length=300, trim_whitespace=True)
    # The conversation so far (the page keeps it; nothing is stored), oldest first.
    history = AskTurnSerializer(many=True, required=False, default=list)

    def validate_history(self, value: list[dict[str, str]]) -> list[dict[str, str]]:
        return value[-6:]  # recent turns are enough context, and keep the request small


class PlanAskView(APIView):
    """A follow-up question about a saved plan, answered by the AI from the plan's own facts
    (and its departure options, once loaded). Not stored. 503 provider_not_configured when no
    GEMINI_API_KEY is set."""

    throttle_scope = "ask"

    @extend_schema(request=AskSerializer, responses=OpenApiTypes.OBJECT)
    def post(self, request: Request, plan_id: str) -> Response:
        plan = get_object_or_404(Plan, id=plan_id)
        data = AskSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        answer = async_to_sync(answer_question)(
            get_briefers(),
            plan.result,
            plan.departures,
            plan.briefing,
            data.validated_data["history"],
            data.validated_data["question"],
        )
        return Response(answer, headers={"Cache-Control": "no-store"})


class RulesView(APIView):
    """The risk thresholds, load rules and ranking order this server scores plans with."""

    @extend_schema(responses=OpenApiTypes.OBJECT)
    def get(self, request: Request) -> Response:
        return Response(current_rules().as_dict(), headers={"Cache-Control": "public, max-age=300"})


class StatsView(APIView):
    """Aggregates for the Insights page; recomputed at most once a minute."""

    @extend_schema(responses=OpenApiTypes.OBJECT)
    def get(self, request: Request) -> Response:
        stats = cache.get(STATS_CACHE_KEY)
        if stats is None:
            stats = plan_stats()
            cache.set(STATS_CACHE_KEY, stats, STATS_TTL_S)
        return Response(stats, headers={"Cache-Control": f"public, max-age={STATS_TTL_S}"})


class GeocodeView(APIView):
    """Place suggestions worldwide, for the origin/destination boxes."""

    throttle_scope = "geocode"

    @extend_schema(
        parameters=[OpenApiParameter("q", str, required=True)], responses=OpenApiTypes.OBJECT
    )
    def get(self, request: Request) -> Response:
        query = " ".join(request.query_params.get("q", "").split())
        if len(query) < 3:
            raise ValidationError({"q": "Type at least 3 characters."})
        provider = get_routing_provider()
        key = f"geo:{provider.name}:{query.lower()}"
        places = cache.get(key)
        if places is None:
            found: list[Place] = async_to_sync(self._lookup)(provider, query)
            places = [{"lat": p.lat, "lon": p.lon, "label": p.label} for p in found]
            cache.set(key, places, GEOCODE_TTL_S)
        return Response({"results": places}, headers={"Cache-Control": "public, max-age=3600"})

    @staticmethod
    async def _lookup(provider, query: str) -> list[Place]:
        async with httpx.AsyncClient(timeout=10) as client:
            return await provider.geocode(client, query)


class TimezoneView(APIView):
    """The IANA time zone at a point, so departures are entered in the origin's local time."""

    throttle_scope = "geocode"

    @extend_schema(
        parameters=[
            OpenApiParameter("lat", float, required=True),
            OpenApiParameter("lon", float, required=True),
        ],
        responses=OpenApiTypes.OBJECT,
    )
    def get(self, request: Request) -> Response:
        try:
            lat = float(request.query_params["lat"])
            lon = float(request.query_params["lon"])
        except (KeyError, ValueError):
            raise ValidationError({"lat": "lat and lon are required numbers."}) from None
        key = f"tz:{lat:.2f}:{lon:.2f}"
        info = cache.get(key)
        if info is None:
            info = async_to_sync(self._lookup)((lat, lon))
            cache.set(key, info, TIMEZONE_TTL_S)
        return Response(info, headers={"Cache-Control": "public, max-age=86400"})

    @staticmethod
    async def _lookup(point: tuple[float, float]) -> dict:
        async with httpx.AsyncClient(timeout=10) as client:
            return await get_weather_provider().timezone_at(client, point)
