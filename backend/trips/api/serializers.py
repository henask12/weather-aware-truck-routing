from __future__ import annotations

from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from rest_framework import serializers

from trips.domain.geo import haversine_m
from trips.domain.sampling import ALLOWED_INTERVALS_MI
from trips.domain.units import miles_to_meters
from trips.providers.base import Place
from trips.services.plans import PlanRequest

# Forecasts must cover departure plus the drive; Open-Meteo's horizon is 16 days.
MAX_DAYS_AHEAD = 5
PAST_GRACE = timedelta(hours=1)
MIN_TRIP_MI = 1
MAX_LOAD_LB = 100_000


NORTH_AMERICA_ONLY = {
    "min_value": "Only places in the US and Canada are supported.",
    "max_value": "Only places in the US and Canada are supported.",
}


class PlaceSerializer(serializers.Serializer):
    lat = serializers.FloatField(min_value=14, max_value=84, error_messages=NORTH_AMERICA_ONLY)
    lon = serializers.FloatField(min_value=-170, max_value=-50, error_messages=NORTH_AMERICA_ONLY)
    label = serializers.CharField(max_length=200, allow_blank=True, default="")


class PlanRequestSerializer(serializers.Serializer):
    origin = PlaceSerializer()
    destination = PlaceSerializer()
    departure_local = serializers.CharField(
        help_text="Wall-clock departure time in `timezone`, e.g. 2026-12-08T06:00"
    )
    timezone = serializers.CharField(help_text="IANA time zone, e.g. America/Denver")
    load_lb = serializers.IntegerField(min_value=1, max_value=MAX_LOAD_LB)
    interval_mi = serializers.ChoiceField(choices=ALLOWED_INTERVALS_MI)

    def validate_timezone(self, value: str) -> str:
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError):
            raise serializers.ValidationError("Unknown time zone.") from None
        return value

    def validate(self, attrs: dict) -> dict:
        try:
            local = datetime.fromisoformat(attrs["departure_local"])
        except ValueError:
            raise serializers.ValidationError(
                {"departure_local": "Use the format YYYY-MM-DDTHH:MM."}
            ) from None
        if local.tzinfo is not None:
            raise serializers.ValidationError(
                {"departure_local": "Give a wall-clock time without an offset; set `timezone`."}
            )
        departure = local.replace(tzinfo=ZoneInfo(attrs["timezone"]))
        now = datetime.now(timezone.utc)
        if departure < now - PAST_GRACE:
            raise serializers.ValidationError({"departure_local": "Departure is in the past."})
        if departure > now + timedelta(days=MAX_DAYS_AHEAD):
            raise serializers.ValidationError(
                {"departure_local": f"Departure must be within {MAX_DAYS_AHEAD} days."}
            )

        origin, destination = attrs["origin"], attrs["destination"]
        gap = haversine_m((origin["lat"], origin["lon"]), (destination["lat"], destination["lon"]))
        if gap < miles_to_meters(MIN_TRIP_MI):
            raise serializers.ValidationError(
                {"destination": "Origin and destination are the same place."}
            )
        attrs["departure"] = departure
        return attrs

    def to_request(self) -> PlanRequest:
        data = self.validated_data
        return PlanRequest(
            origin=Place(**data["origin"]),
            destination=Place(**data["destination"]),
            departure=data["departure"],
            timezone=data["timezone"],
            load_lb=data["load_lb"],
            interval_mi=data["interval_mi"],
        )
