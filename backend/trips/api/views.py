from django.conf import settings
from drf_spectacular.utils import extend_schema, inline_serializer
from rest_framework import serializers
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView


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
