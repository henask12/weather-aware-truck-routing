"""The risk rules this deployment uses: the brief's defaults, overridden by RISK_RULES."""

from __future__ import annotations

from functools import lru_cache

from django.conf import settings

from trips.domain.risk import RiskRules


@lru_cache(maxsize=1)
def current_rules() -> RiskRules:
    return RiskRules.from_mapping(settings.RISK_RULES)
