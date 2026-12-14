"""Hermes 1.0 native observer. No LLM call, prompt rewrite or tool response."""
import atexit
from collections import OrderedDict
import hashlib
import hmac
import json
import os
import queue
import re
import threading
import urllib.request


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class Observer:
    def __init__(self):
        self.key = os.getenv("AGENT_OFFICE_HERMES_EVENT_KEY", "")
        self.url = os.getenv("AGENT_OFFICE_BRIDGE_URL", "http://127.0.0.1:8969").rstrip("/") + "/api/engines/hermes/events"
        part = os.getenv("AGENT_OFFICE_HERMES_PART", "cpkg")
        self.part = part if re.fullmatch(r"[a-zA-Z0-9_-]{1,96}", part) else "cpkg"
        users = os.getenv("AGENT_OFFICE_HERMES_USERS", "")
        self.allowed = {user.strip() for user in users.split(",") if user.strip()}
        self.children = OrderedDict()
        self.turns = OrderedDict()
        self.speaking = set()
        self.lock = threading.Lock()
        self.events = queue.Queue(maxsize=512)
        self.thread = None

    def ref(self, *parts):
        data = json.dumps(parts, ensure_ascii=True, separators=(",", ":")).encode()
        return hmac.new(self.key.encode(), data, hashlib.sha256).hexdigest()

    def _deliver(self):
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())
        while True:
            event = self.events.get()
            try:
                if event is None:
                    return
                req = urllib.request.Request(
                    self.url,
                    data=json.dumps(event).encode(),
                    headers={"Content-Type": "application/json", "Authorization": "Bearer " + self.key},
                )
                with opener.open(req, timeout=0.55):
                    pass
            except Exception:
                # Observation is optional. Never log raw inputs or block inference.
                pass
            finally:
                self.events.task_done()

    def close(self):
        if self.thread and self.thread.is_alive():
            try:
                self.events.put_nowait(None)
            except queue.Full:
                return
            self.thread.join(timeout=1)

    def emit(self, kind, group, **extra):
        if self.thread is None:
            self.thread = threading.Thread(target=self._deliver, name="agent-office-events", daemon=True)
            self.thread.start()
            atexit.register(self.close)
        session, turn = group
        self.events.put_nowait({"type": kind, "session": session, "turn": turn, **extra})

    def callback(self, hook):
        def handle(**kwargs):
            if not self.key:
                return
            try:
                # Keep dispatch order across concurrent tool and worker threads.
                with self.lock:
                    self._observe(hook, kwargs)
            except Exception:
                pass
        return handle

    def _observe(self, hook, data):
        sub = hook in ("subagent_start", "subagent_stop")
        session = data.get("parent_session_id" if sub else "session_id")
        turn = data.get("parent_turn_id" if sub else "turn_id")
        if not session or str(session).startswith("ao-hermes-"):
            return
        sid = self.ref(session)
        child = self.children.get(sid)
        if hook == "pre_llm_call":
            if child or data.get("parent_session_id"):
                return
            if self.allowed and str(data.get("sender_id") or "") not in self.allowed:
                return
            turn_key = self.ref(sid, turn or data.get("task_id") or os.urandom(16).hex())
            if turn_key in self.turns:
                return
            self.turns[turn_key] = (sid, turn_key)
            if len(self.turns) > 2048:
                expired, _ = self.turns.popitem(last=False)
                self.speaking.discard(expired)
            self.emit("turn.start", self.turns[turn_key], part=self.part)
            return
        group = child or (self.turns.get(self.ref(sid, turn)) if turn else
                          next((g for g in reversed(self.turns.values()) if g[0] == sid), None))
        if sub:
            target = data.get("child_session_id")
            if not target:
                return
            target_id = self.ref(target)
            if hook == "subagent_stop":
                linked = self.children.pop(target_id, None)
                if linked:
                    status = data.get("child_status")
                    self.emit("child.end", linked, child=target_id, status="succeeded" if status == "completed"
                              else "cancelled" if status in ("interrupted", "cancelled") else "failed")
            elif group:
                self.children[target_id] = group
                if len(self.children) > 2048:
                    self.children.popitem(last=False)
                self.emit("child.start", group, child=target_id, **({"parent": sid} if child else {}))
            return
        if not group:
            return
        if hook in ("on_tool_start", "post_tool_call"):
            tool = str(data.get("tool_name") or "tool")
            ref = self.ref(sid, turn, data.get("tool_call_id") or data.get("task_id"), tool)
            if hook == "on_tool_start":
                name = tool if re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_.-]{0,79}", tool) else "tool"
                self.emit("tool.start", group, call=ref, tool=name, **({"child": sid} if child else {}))
            else:
                status = data.get("status")
                failed = data.get("error_type") or status in ("error", "failed", "blocked", "denied")
                self.emit("tool.end", group, call=ref, status="cancelled" if status in ("cancelled","interrupted")
                          else "failed" if failed else "succeeded")
        elif not child:
            if hook == "post_llm_call" or (hook == "on_stream_delta" and data.get("kind") == "text"):
                if group[1] not in self.speaking:
                    self.speaking.add(group[1])
                    self.emit("turn.responding", group)
            elif hook == "on_session_end":
                self.turns.pop(group[1], None)
                self.speaking.discard(group[1])
                status = ("cancelled" if data.get("interrupted") else
                          "failed" if data.get("failed") or not data.get("completed") else "succeeded")
                self.emit("turn.end", group, status=status)


def register(ctx):
    observer = Observer()
    for hook in ("pre_llm_call", "on_tool_start", "post_tool_call", "subagent_start",
                 "subagent_stop", "on_stream_delta", "post_llm_call", "on_session_end"):
        ctx.register_hook(hook, observer.callback(hook))
