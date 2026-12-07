import pytest
from django.core.cache import cache

from trips.services.rules import current_rules


@pytest.fixture(autouse=True)
def _clear_cache():
    """Weather, geocode and throttle state, and the cached rules, must not leak between tests."""
    cache.clear()
    current_rules.cache_clear()
    yield
    cache.clear()
    current_rules.cache_clear()
