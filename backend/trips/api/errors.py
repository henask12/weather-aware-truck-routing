"""One error shape for the whole API: {"error": <code>, "detail": <message>, "fields"?: {...}}."""

from __future__ import annotations

from typing import Any

from django.http import Http404
from rest_framework import exceptions
from rest_framework.response import Response
from rest_framework.views import exception_handler as drf_exception_handler

from trips.providers.base import ProviderError, ProviderRateLimited


def exception_handler(exc: Exception, context: dict[str, Any]) -> Response | None:
    if isinstance(exc, ProviderError):
        response = Response({"error": exc.code, "detail": exc.detail}, status=exc.status)
        if isinstance(exc, ProviderRateLimited):
            response["Retry-After"] = "30"
        return response

    if isinstance(exc, Http404):
        exc = exceptions.NotFound()
    response = drf_exception_handler(exc, context)
    if response is None:
        return None
    if isinstance(exc, exceptions.ValidationError):
        response.data = {
            "error": "invalid_request",
            "detail": "Some fields need fixing.",
            "fields": response.data,
        }
    elif isinstance(exc, exceptions.APIException):
        response.data = {"error": exc.default_code, "detail": str(exc.detail)}
    return response
