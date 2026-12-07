from django.urls import path

from . import views

urlpatterns = [
    path("health", views.HealthView.as_view(), name="health"),
    path("plans", views.PlanCreateView.as_view(), name="plan-create"),
    path("plans/<uuid:plan_id>", views.PlanDetailView.as_view(), name="plan-detail"),
    path("plans/<uuid:plan_id>/heatmap", views.PlanHeatmapView.as_view(), name="plan-heatmap"),
    path("geocode", views.GeocodeView.as_view(), name="geocode"),
    path("timezone", views.TimezoneView.as_view(), name="timezone"),
]
