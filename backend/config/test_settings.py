"""Settings for pytest: no real secrets, no provider keys, no external services."""

import os

os.environ.setdefault("DJANGO_SECRET_KEY", "test-only-secret-key")
os.environ["ROUTING_API_KEY"] = ""
os.environ["GEMINI_API_KEY"] = ""
os.environ["RISK_RULES"] = ""
os.environ.pop("DATABASE_URL", None)
os.environ.pop("REDIS_URL", None)

from .settings import *  # noqa: F403

DATABASES = {"default": {"ENGINE": "django.db.backends.sqlite3", "NAME": ":memory:"}}
CACHES = {"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}}

REST_FRAMEWORK = {
    **REST_FRAMEWORK,  # noqa: F405
    "DEFAULT_THROTTLE_RATES": {
        "plans": "1000/min",
        "geocode": "1000/min",
        "briefing": "1000/min",
        "ask": "1000/min",
    },
}
