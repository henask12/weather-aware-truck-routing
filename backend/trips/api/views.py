from __future__ import annotations

import httpx
from asgiref.sync import async_to_sync
from django.conf import settings
from django.core.cache import cache
from django.shortcuts import get_object_or_404
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import OpenApiParameter, extend_schema, inline_serializer
from rest_framework import serializers, status
from rest_framework.exceptions import ValidationError
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from trips.models import Plan
from trips.providers import get_routing_provider, get_weather_provider
from trips.providers.base import Place
from trips.services.plans import build_heatmap, create_plan, server_timing

from .serializers import PlanRequestSerializer

GEOCODE_TTL_S = 24 * 3600
TIMEZONE_TTL_S = 30 * 24 * 3600
IMMUTABLE = "public, max-age=86400, immutable"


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
            },
            headers={"Cache-Control": "no-store"},
        )


class PlanCreateView(APIView):
    """Plan a trip: 3 truck routes, weather risk at each checkpoint's ETA, and a ranking."""

    throttle_scope = "plans"

    @extend_schema(request=PlanRequestSerializer, responses={201: OpenApiTypes.OBJECT})
    def post(self, request: Request) -> Response:
        serializer = PlanRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        plan_request = serializer.to_request()

        result, timings = async_to_sync(create_plan)(
            plan_request, get_routing_provider(), get_weather_provider()
        )
        plan = Plan.objects.create(request=result["request"], result=result)
        response = Response(_plan_body(plan), status=status.HTTP_201_CREATED)
        response["Server-Timing"] = server_timing(timings)
        response["Cache-Control"] = "no-store"
        return response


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


class GeocodeView(APIView):
    """Place suggestions in the US and Canada, for the origin/destination boxes."""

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
