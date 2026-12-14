"""
title: Agent Office Live
description: Show turn and tool activity in Agent Office without exporting conversation content.
version: 1.0.0
"""

import asyncio
import hashlib
import hmac
import json
import os
import re
import urllib.request


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def _ref(key, *parts):
    data = json.dumps(parts, ensure_ascii=True, separators=(",", ":")).encode()
    return hmac.new(key.encode(), data, hashlib.sha256).hexdigest()


def _send(key, payload):
    base = os.environ.get("AGENT_OFFICE_BRIDGE_URL", "http://127.0.0.1:8969").rstrip("/")
    request = urllib.request.Request(
        base + "/api/engines/openwebui/events",
        data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + key},
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())
    with opener.open(request, timeout=0.45):
        pass


class Filter:
    """Install as an Open WebUI Filter on the intended model(s)."""

    @staticmethod
    async def _emit(metadata, kind, **fields):
        try:
            key = os.environ.get("AGENT_OFFICE_OPENWEBUI_EVENT_KEY")
            turn = metadata.get("_agent_office_turn")
            if not (key and turn) or turn.get("offline"):
                return
            # Pick fields explicitly. Never send arbitrary metadata supplied by a client.
            event = {"type": kind, "session": turn["session"], "turn": turn["turn"], **fields}
            await asyncio.wait_for(asyncio.to_thread(_send, key, event), timeout=0.65)
        except Exception:
            # An unavailable visualization service must not stop the user's answer.
            if kind == "turn.start" and isinstance(metadata, dict):
                state = metadata.get("_agent_office_turn")
                if isinstance(state, dict):
                    state["offline"] = True

    async def inlet(self, body: dict, __metadata__: dict = None, __user__: dict = None,
                    __request__=None, __chat_id__=None, __message_id__=None) -> dict:
        meta = __metadata__ if isinstance(__metadata__, dict) else body.get("metadata", {})
        try:
            meta.pop("_agent_office_turn", None)
            key = os.environ.get("AGENT_OFFICE_OPENWEBUI_EVENT_KEY")
            if not key or meta.get("task") or getattr(__request__, "headers", {}).get("x-agent-office-origin") == "bridge":
                return body
            chat = __chat_id__ or meta.get("chat_id") or body.get("chat_id")
            message = __message_id__ or meta.get("message_id") or body.get("id")
            if not chat or not message:
                return body
            user = (__user__ or {}).get("id", "")
            allowed = os.environ.get("AGENT_OFFICE_OPENWEBUI_USERS", "").strip()
            if allowed and user not in {s.strip() for s in allowed.split(",")}:
                return body
            session = _ref(key, user, chat)
            meta["_agent_office_turn"] = {
                "session": session, "turn": _ref(key, session, message), "calls": {},
            }
            part = os.environ.get("AGENT_OFFICE_OPENWEBUI_PART", "cpkg")
            await self._emit(meta, "turn.start", part=part if re.fullmatch(r"[a-zA-Z0-9_-]{1,96}", part) else "cpkg")
        except Exception:
            pass
        return body

    async def stream(self, event: dict, __metadata__: dict = None) -> dict:
        try:
            meta = __metadata__ or {}
            state = meta.get("_agent_office_turn")
            if not state or state.get("closed"):
                return event
            if event.get("error"):
                state["closed"] = True
                await self._emit(meta, "turn.end", status="failed")
            elif not state.get("responding") and any(
                (c.get("delta") or {}).get("content") for c in event.get("choices", [])
            ):
                state["responding"] = True
                await self._emit(meta, "turn.responding")
        except Exception:
            pass
        return event

    async def _tools(self, body, meta):
        # A delta can merely propose a call. Only count a tool when a completed
        # exchange is present in this turn's messages, not the previous transcript.
        state = meta.get("_agent_office_turn")
        key = os.environ.get("AGENT_OFFICE_OPENWEBUI_EVENT_KEY")
        if not state or not key:
            return
        calls, results = {}, {}
        for message in body.get("messages", []):
            if message.get("role") == "user":
                calls.clear()
                results.clear()
            for call in message.get("tool_calls") or []:
                if isinstance(call, dict):
                    calls[call.get("id")] = (call.get("function") or {}).get("name")
            if message.get("role") == "tool":
                results[message.get("tool_call_id")] = message.get("status")
            for entry in message.get("output") or []:
                if not isinstance(entry, dict):
                    continue
                ref = entry.get("call_id")
                if entry.get("type") == "function_call":
                    calls[ref] = entry.get("name")
                if entry.get("type") == "function_call_output":
                    results[ref] = entry.get("status")
        batch = []
        for call_id, status in results.items():
            if not call_id or call_id not in calls or len(state["calls"]) >= 64:
                continue
            call = _ref(key, state["turn"], call_id)
            if call in state["calls"]:
                continue
            state["calls"][call] = True
            name = str(calls[call_id] or "tool")
            tool = name if re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_.-]{0,79}", name) else "tool"
            outcome = ("failed" if status in ("failed", "error") else
                       "cancelled" if status in ("cancelled", "canceled") else "succeeded")
            batch.append({"call": call, "tool": tool, "status": outcome})
        if batch:
            await asyncio.gather(*(self._emit(meta, "tools.report", results=batch[i:i + 16])
                                   for i in range(0, len(batch), 16)))

    async def request(self, body: dict, __metadata__: dict = None) -> dict:
        try:
            await self._tools(body, __metadata__ or {})
        except Exception:
            pass
        return body

    async def outlet(self, body: dict, __metadata__: dict = None) -> dict:
        try:
            meta = __metadata__ or {}
            state = meta.get("_agent_office_turn")
            if not state or state.get("closed"):
                return body
            state["closed"] = True
            try:
                await self._tools(body, meta)
            except Exception:
                pass
            reply = (body.get("messages") or [{}])[-1]
            reason = reply.get("finish_reason")
            failed = body.get("error") or reply.get("error") or reason in ("error", "failed")
            cancelled = reason in ("cancelled", "canceled", "abort")
            await self._emit(meta, "turn.end", status="failed" if failed else "cancelled" if cancelled else "succeeded")
        except Exception:
            pass
        return body
