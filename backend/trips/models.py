import uuid

from django.db import models


class Plan(models.Model):
    """A saved trip plan. Its id is the shareable link; its weather is a snapshot from
    when it was created, so a saved storm example keeps showing the storm."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    created_at = models.DateTimeField(auto_now_add=True)
    request = models.JSONField()
    result = models.JSONField()
    heatmap = models.JSONField(null=True, blank=True)
    # A few hundred bytes per plan for the Insights page, so stats never load the 90 KB result.
    summary = models.JSONField(null=True, blank=True)
    # The optional AI trip briefing, written once on request: {"text", "model", "created_at"}.
    briefing = models.JSONField(null=True, blank=True)
    # The best route for each departure hour over the next day, computed once on request.
    departures = models.JSONField(null=True, blank=True)

    class Meta:
        ordering = ("-created_at",)
        indexes = (models.Index(fields=("created_at",), name="plan_created_at"),)

    def __str__(self) -> str:
        origin = self.request.get("origin", {}).get("label", "?")
        destination = self.request.get("destination", {}).get("label", "?")
        return f"{origin} → {destination} ({self.created_at:%Y-%m-%d %H:%M})"
