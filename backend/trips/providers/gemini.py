"""Google Gemini, for the optional trip briefing (https://ai.google.dev/gemini-api/docs).

The key goes in the x-goog-api-key header, never the URL, so it can't reach access logs.
"""

from __future__ import annotations

import json
from typing import Any

import httpx

from .base import ProviderUnavailable, raise_for_provider_status

API_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"

SYSTEM = """You brief a truck driver before a trip. You get the trip plan as JSON: the routes \
the planner compared, the risk on each stretch at the time the truck gets there, and the \
route it recommends with its reason.

Write the briefing from that data only. Never invent roads, places, times, numbers or \
conditions, and never change the recommendation. Talk like a dispatcher, not a report: the \
driver already sees the route list, so do not restate rankings or compare every route.
- Start with the route by its roads and when it arrives.
- If a faster route exists (lower drive_time_h), say in one sentence why it was not chosen: \
its worst risky stretch with mile markers, local times, conditions and level, and how much \
longer the recommended route takes. This is the most useful sentence; never skip it.
- Then each hazard on the recommended route with mile markers, local times, the conditions \
and their level, most serious first. If it has none, say the forecast shows no weather \
concerns on it. Add what the driver should expect or do (slow down, expect gusts on open \
stretches) only when it follows from those conditions.
- If the recommended route has required_stops, name them in one sentence (kind, mile, times).
- If no route is free of No Travel, say so plainly and suggest checking a later departure.
At most 90 words, plain sentences, no headings, no markdown."""


ASK_SYSTEM = """You answer a truck dispatcher's questions about one trip plan. You get the plan \
as JSON: the routes compared, the risk on each stretch at the time the truck gets there, the \
recommended route with its reason, and, when known, departure_options (the best route and its \
risk if the truck left 0-24 hours later).

Answer from that data only, in at most 80 words of plain sentences, no markdown. Use mile \
markers, local times, conditions and levels from the data. Never invent roads, places, times, \
numbers or conditions, and never change the recommendation. If the data cannot answer (for \
example a road closure, traffic, or a departure more than 24 hours later), say so in one \
sentence and say what the app can show instead (the routes, hazards, map or departure strip). \
If the question is not about this trip, say you can only answer questions about this plan."""

Turn = dict[str, str]  # {"question": ..., "answer": ...}


class GeminiBriefer:
    name = "gemini"

    def __init__(self, api_key: str, model: str) -> None:
        self.api_key = api_key
        self.model = model

    async def brief(self, client: httpx.AsyncClient, facts: dict[str, Any]) -> str:
        return await self._generate(client, SYSTEM, [_user(json.dumps(facts))], max_tokens=600)

    async def ask(
        self, client: httpx.AsyncClient, facts: dict[str, Any], history: list[Turn], question: str
    ) -> str:
        """Answer a follow-up question; `history` is the conversation so far, oldest first."""
        contents = [_user(json.dumps(facts)), _model("Understood. Ask me about this plan.")]
        for turn in history:
            contents += [_user(turn["question"]), _model(turn["answer"])]
        contents.append(_user(question))
        return await self._generate(client, ASK_SYSTEM, contents, max_tokens=400)

    async def _generate(
        self,
        client: httpx.AsyncClient,
        system: str,
        contents: list[dict[str, Any]],
        max_tokens: int,
    ) -> str:
        body = {
            "systemInstruction": {"parts": [{"text": system}]},
            "contents": contents,
            "generationConfig": {"temperature": 0.2, "maxOutputTokens": max_tokens},
        }
        try:
            response = await client.post(
                API_URL.format(model=self.model),
                json=body,
                headers={"x-goog-api-key": self.api_key},
            )
        except httpx.TimeoutException:
            raise ProviderUnavailable("Gemini timed out") from None
        except httpx.HTTPError as exc:
            raise ProviderUnavailable("Gemini could not be reached") from exc
        raise_for_provider_status(response, "Gemini")
        return parse_text(response.json())


def _user(text: str) -> dict[str, Any]:
    return {"role": "user", "parts": [{"text": text}]}


def _model(text: str) -> dict[str, Any]:
    return {"role": "model", "parts": [{"text": text}]}


def parse_text(payload: dict[str, Any]) -> str:
    candidates = payload.get("candidates") or []
    parts = (candidates[0].get("content") or {}).get("parts", []) if candidates else []
    text = "".join(part.get("text", "") for part in parts if not part.get("thought")).strip()
    if not text:
        raise ProviderUnavailable("Gemini returned no text")
    return text
