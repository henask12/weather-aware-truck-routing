from django.apps import AppConfig


class TripsConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "trips"

    def ready(self) -> None:
        # Fail at startup, not on the first plan, if RISK_RULES is invalid.
        from trips.services.rules import current_rules

        current_rules()
