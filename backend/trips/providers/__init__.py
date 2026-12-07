"""Provider adapters. Views get providers from these factories so tests can swap in fakes."""

from django.conf import settings

from .base import ProviderNotConfigured, RoutingProvider
from .here import HereProvider
from .openmeteo import OpenMeteoProvider
from .tomtom import TomTomProvider


def get_routing_provider() -> RoutingProvider:
    if not settings.ROUTING_API_KEY:
        raise ProviderNotConfigured(
            "No routing API key is configured. Set ROUTING_API_KEY in backend/.env."
        )
    if settings.ROUTING_PROVIDER == "tomtom":
        return TomTomProvider(settings.ROUTING_API_KEY)
    if settings.ROUTING_PROVIDER == "here":
        return HereProvider(settings.ROUTING_API_KEY)
    raise ProviderNotConfigured(f"Unknown ROUTING_PROVIDER {settings.ROUTING_PROVIDER!r}")


def get_weather_provider() -> OpenMeteoProvider:
    return OpenMeteoProvider(
        base_url=settings.OPEN_METEO_URL,
        api_key=settings.OPEN_METEO_API_KEY,
    )
