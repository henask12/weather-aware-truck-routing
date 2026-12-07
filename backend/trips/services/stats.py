"""Aggregates for the Insights page.

Reads only each plan's small `summary` column (never the 80-90 KB result), counts plans per
day in SQL, and looks at the most recent RECENT_LIMIT plans for the rest. The view caches the
answer for a minute, so a busy dashboard costs one query set per minute.
"""

from __future__ import annotations

from collections import Counter
from datetime import datetime, timedelta
from typing import Any

import numpy as np
from django.db.models import Count
from django.db.models.functions import TruncDate
from django.utils import timezone

from trips.models import Plan

RECENT_LIMIT = 1000
STAGES = ("routing", "weather", "scoring")
LEVELS = ("low", "moderate", "high", "severe", "no_travel")


def _percentiles(values: list[float]) -> dict[str, float] | None:
    if not values:
        return None
    p50, p90 = np.percentile(values, [50, 90])
    return {"p50": round(float(p50)), "p90": round(float(p90))}


def plan_stats(now: datetime | None = None, days: int = 14) -> dict[str, Any]:
    now = now or timezone.now()
    first_day = (now - timedelta(days=days - 1)).date()

    counts = dict(
        Plan.objects.filter(created_at__date__gte=first_day)
        .annotate(day=TruncDate("created_at"))
        .values_list("day")
        .annotate(n=Count("id"))
        .values_list("day", "n")
    )
    per_day = [
        {"date": (day := first_day + timedelta(days=i)).isoformat(), "plans": counts.get(day, 0)}
        for i in range(days)
    ]

    summaries: list[dict[str, Any]] = list(
        Plan.objects.filter(summary__isnull=False)
        .order_by("-created_at")
        .values_list("summary", flat=True)[:RECENT_LIMIT]
    )
    n = len(summaries)
    timed = [s["ms"] for s in summaries if all(stage in s.get("ms", {}) for stage in STAGES)]
    risk_mix = Counter(s.get("worst_level") or "unknown" for s in summaries)
    trips = Counter((s["origin"], s["destination"]) for s in summaries)

    def share(count: int) -> float:
        return round(count / n, 3) if n else 0.0

    changed = sum(1 for s in summaries if s.get("weather_changed_pick"))
    routes_found = Counter(s["routes"] for s in summaries)
    return {
        "generated_at": now.isoformat(),
        "total_plans": Plan.objects.count(),
        "sample": n,  # plans the figures below are computed from (the most recent ones)
        "per_day": per_day,
        "weather_changed_pick": {"count": changed, "share": share(changed)},
        "load_rule_plans": sum(1 for s in summaries if s.get("load_rule")),
        "no_safe_route_plans": sum(1 for s in summaries if s.get("no_safe_route")),
        "routes_found": {str(k): v for k, v in sorted(routes_found.items())},
        "recommended_worst_level": {
            level: risk_mix.get(level, 0) for level in (*LEVELS, "unknown")
        },
        "planning_ms": {
            **{stage: _percentiles([t[stage] for t in timed]) for stage in STAGES},
            "total": _percentiles([sum(t[stage] for stage in STAGES) for t in timed]),
            "sample": len(timed),
        },
        "top_trips": [
            {"origin": origin, "destination": destination, "plans": count}
            for (origin, destination), count in trips.most_common(5)
        ],
    }
