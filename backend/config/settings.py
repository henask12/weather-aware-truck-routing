"""Django settings. Everything environment-specific comes from env vars (see .env.example)."""

import json
import os
from pathlib import Path

import dj_database_url
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


def env_bool(name: str, default: bool = False) -> bool:
    return os.getenv(name, str(default)).strip().lower() in {"1", "true", "yes", "on"}


def env_list(name: str, default: str = "") -> list[str]:
    return [item.strip() for item in os.getenv(name, default).split(",") if item.strip()]


DEBUG = env_bool("DEBUG", default=False)
SECRET_KEY = os.getenv("DJANGO_SECRET_KEY") or ("dev-only-insecure-key" if DEBUG else None)
if not SECRET_KEY:
    raise RuntimeError("DJANGO_SECRET_KEY must be set when DEBUG is false")

ALLOWED_HOSTS = env_list("ALLOWED_HOSTS", "localhost,127.0.0.1")

INSTALLED_APPS = [
    "django.contrib.contenttypes",
    "django.contrib.staticfiles",
    "rest_framework",
    "drf_spectacular",
    "trips",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    # Plans and heatmaps are 80-90 KB of JSON; gzip cuts them to 7-30 KB. Responses hold no
    # secrets or CSRF tokens, so compression-oracle attacks (BREACH) have nothing to read.
    "trips.api.middleware.GZipExceptStreamsMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"
ASGI_APPLICATION = "config.asgi.application"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {"context_processors": ["django.template.context_processors.request"]},
    }
]

DATABASES = {
    "default": dj_database_url.config(
        default=f"sqlite:///{BASE_DIR / 'db.sqlite3'}",
        conn_max_age=600,
        # Neon suspends idle databases and drops their connections; check before reuse.
        conn_health_checks=True,
    )
}

REDIS_URL = os.getenv("REDIS_URL")
CACHES = {
    "default": (
        {"BACKEND": "django.core.cache.backends.redis.RedisCache", "LOCATION": REDIS_URL}
        if REDIS_URL
        else {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}
    )
}

REST_FRAMEWORK = {
    # Public, read-mostly API with no user accounts: no auth, so no CSRF/session coupling.
    "DEFAULT_AUTHENTICATION_CLASSES": [],
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.AllowAny"],
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"]
    + (["rest_framework.renderers.BrowsableAPIRenderer"] if DEBUG else []),
    "DEFAULT_SCHEMA_CLASS": "drf_spectacular.openapi.AutoSchema",
    "UNAUTHENTICATED_USER": None,
    "EXCEPTION_HANDLER": "trips.api.errors.exception_handler",
    # Protects the shared weather/routing quotas from a runaway client.
    "DEFAULT_THROTTLE_CLASSES": ["rest_framework.throttling.ScopedRateThrottle"],
    "DEFAULT_THROTTLE_RATES": {
        "plans": os.getenv("THROTTLE_PLANS", "20/min"),
        "geocode": os.getenv("THROTTLE_GEOCODE", "120/min"),
        "briefing": os.getenv("THROTTLE_BRIEFING", "10/min"),
        "ask": os.getenv("THROTTLE_ASK", "20/min"),
    },
}

SPECTACULAR_SETTINGS = {
    "TITLE": "Weather-Aware Truck Routing API",
    "DESCRIPTION": "Ranks truck routes by forecast weather risk at each checkpoint's ETA.",
    "VERSION": "0.1.0",
}

# Routing provider ("here" or "tomtom") and its key. Read by trips.providers.
ROUTING_PROVIDER = os.getenv("ROUTING_PROVIDER", "here").strip().lower()
ROUTING_API_KEY = os.getenv("ROUTING_API_KEY", "")
# Risk thresholds, load rules and ranking order (trips.domain.risk.RiskRules). JSON, partial
# allowed, e.g. RISK_RULES='{"wind_mph": [25, 35, 45, 55], "load_severe_lb": 40000}'.
# Checked when the server starts, so a bad value fails the deploy, not a request.
try:
    RISK_RULES = json.loads(os.getenv("RISK_RULES") or "{}")
except json.JSONDecodeError as exc:
    raise RuntimeError(f"RISK_RULES is not valid JSON: {exc}") from exc

# Longest wait for the optional route requests (detour corridors and their retries, provider
# alternatives). The search ends sooner whenever 3 distinct routes are in.
ROUTE_ALTERNATIVES_WAIT_S = float(os.getenv("ROUTE_ALTERNATIVES_WAIT_S", "8.0"))

# Optional AI trip briefing (Google Gemini). Off unless a key is set. Pinned stable models,
# tried in order: when one is rate limited, down or retired, the next one writes the briefing.
# Each has its own quota, so the fallbacks also stretch the free tier. Fast, low-cost models
# are plenty for a 100-word summary. GEMINI_MODEL (one name) still works and goes first.
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")
GEMINI_MODELS = [
    name.strip()
    for name in (
        os.getenv("GEMINI_MODEL", "")
        + ","
        + os.getenv("GEMINI_MODELS", "gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.5-flash")
    ).split(",")
    if name.strip()
]
GEMINI_MODELS = list(dict.fromkeys(GEMINI_MODELS))  # drop repeats, keep order

# Weather. A paid Open-Meteo plan uses https://customer-api.open-meteo.com/v1/forecast + a key.
OPEN_METEO_URL = os.getenv("OPEN_METEO_URL", "https://api.open-meteo.com/v1/forecast")
OPEN_METEO_API_KEY = os.getenv("OPEN_METEO_API_KEY", "")

LANGUAGE_CODE = "en-us"
TIME_ZONE = "UTC"
USE_I18N = False
USE_TZ = True

STATIC_URL = "static/"
STATIC_ROOT = BASE_DIR / "staticfiles"
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "handlers": {"console": {"class": "logging.StreamHandler"}},
    "root": {"handlers": ["console"], "level": "INFO"},
    # httpx logs every request URL at INFO, and providers take the API key as a query
    # parameter: keep those lines out of the logs.
    "loggers": {
        "httpx": {"level": "WARNING"},
        "httpcore": {"level": "WARNING"},
    },
}
