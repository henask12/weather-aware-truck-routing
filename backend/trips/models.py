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

    class Meta:
        ordering = ("-created_at",)

    def __str__(self) -> str:
        origin = self.request.get("origin", {}).get("label", "?")
        destination = self.request.get("destination", {}).get("label", "?")
        return f"{origin} → {destination} ({self.created_at:%Y-%m-%d %H:%M})"
