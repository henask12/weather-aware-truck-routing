from django.urls import path

from . import views

urlpatterns = [
    path("health", views.HealthView.as_view(), name="health"),
    path("plans", views.PlanCreateView.as_view(), name="plan-create"),
    path("plans/<uuid:plan_id>", views.PlanDetailView.as_view(), name="plan-detail"),
    path("plans/<uuid:plan_id>/heatmap", views.PlanHeatmapView.as_view(), name="plan-heatmap"),
    path(
        "plans/<uuid:plan_id>/departures",
        views.PlanDeparturesView.as_view(),
        name="plan-departures",
    ),
    path("plans/<uuid:plan_id>/briefing", views.PlanBriefingView.as_view(), name="plan-briefing"),
    path("plans/<uuid:plan_id>/ask", views.PlanAskView.as_view(), name="plan-ask"),
    path("rules", views.RulesView.as_view(), name="rules"),
    path("stats", views.StatsView.as_view(), name="stats"),
    path("geocode", views.GeocodeView.as_view(), name="geocode"),
    path("timezone", views.TimezoneView.as_view(), name="timezone"),
]
