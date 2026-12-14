"""Exercise the exact downloadable files against an isolated bridge with stdlib only."""
import asyncio
import importlib.util
import json
import os
from pathlib import Path
from types import SimpleNamespace


def load(name, filename):
    base = Path(__file__).resolve().parents[4] / "integrations"
    spec = importlib.util.spec_from_file_location(name, base / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


async def webui():
    module = load("office_filter", "openwebui/agent_office.py")
    plugin = module.Filter()
    os.environ["AGENT_OFFICE_OPENWEBUI_USERS"] = "allowed"
    prompt = {"role": "user", "content": "fixture-private-prompt"}
    previous = {"role": "assistant", "tool_calls": [{"id": "old", "function": {"name": "ignored"}}]}
    result = {"role": "tool", "tool_call_id": "old", "content": "fixture-private-result"}
    request = {"messages": [previous, result, prompt]}
    meta = {"chat_id": "fixture-chat", "message_id": "fixture-message"}
    user = {"id": "allowed"}
    for person, headers, task in (({"id": "other"}, {}, None), (user, {"x-agent-office-origin": "bridge"}, None),
                                  (user, {}, "title_generation")):
        skip = {**meta, "task": task}
        await plugin.inlet(request, skip, person, SimpleNamespace(headers=headers))
        assert "_agent_office_turn" not in skip
    assert await plugin.inlet(request, meta, user) is request
    assert len(meta["_agent_office_turn"]["session"]) == 64
    response = {"choices": [{"delta": {"content": "fixture-private-answer"}}]}
    assert await plugin.stream(response, meta) is response
    await plugin.stream(response, meta)
    current = {"role": "assistant", "output": [
        {"type": "function_call", "call_id": "new", "name": "get_weather", "arguments": "private-input"},
        {"type": "function_call_output", "call_id": "new", "output": "private-tool-output", "status": "completed"},
    ]}
    request["messages"].append(current)
    assert await plugin.request(request, meta) is request
    assert await plugin.outlet(request, meta) is request
    await plugin.outlet(request, meta)
    failure = {**meta, "message_id": "fixture-next"}
    await plugin.inlet(request, failure, user)
    await plugin.stream({"error": "fixture-error"}, failure)
    await plugin.outlet(request, failure)
    # A broken observer must not interfere with the chat or try every token.
    attempts = []

    def unavailable(*args):
        attempts.append(True)
        raise OSError()

    module._send = unavailable
    offline = {"chat_id": "elsewhere", "message_id": "missed"}
    assert await plugin.inlet(request, offline, user) is request
    await plugin.stream(response, offline)
    assert await plugin.outlet(request, offline) is request
    assert len(attempts) == 1


def hermes():
    module = load("office_observer", "hermes/agent-office/__init__.py")
    os.environ["AGENT_OFFICE_HERMES_USERS"] = "allowed"
    hooks = {}
    module.register(SimpleNamespace(register_hook=lambda name, fn: hooks.__setitem__(name, fn)))
    base = {"session_id": "fixture-session", "turn_id": "fixture-turn"}
    hooks["pre_llm_call"](**base, sender_id="other")
    hooks["pre_llm_call"](session_id="ao-hermes-local", turn_id="skip", sender_id="allowed")
    hooks["pre_llm_call"](**base, sender_id="allowed", user_message="fixture-private-question")
    parent = {"parent_session_id": base["session_id"], "parent_turn_id": base["turn_id"]}
    hooks["subagent_start"](**parent, child_session_id="fixture-child", child_goal="fixture-private-goal")
    hooks["pre_llm_call"](session_id="fixture-child", turn_id="child-turn", sender_id="allowed", **parent)
    work = {"session_id": "fixture-child", "turn_id": "child-turn", "tool_call_id": "fixture-id",
            "tool_name": "read_catalog", "args": {"file": "fixture-private-file"}}
    hooks["on_tool_start"](**work)
    hooks["post_tool_call"](**work, status="ok", result="fixture-private-result")
    hooks["subagent_stop"](**parent, child_session_id="fixture-child", child_status="completed")
    for _ in range(3):
        hooks["on_stream_delta"](**base, kind="text", delta="fixture-private-response")
    hooks["post_llm_call"](**base)
    hooks["on_session_end"](**base, completed=True)
    hooks["pre_llm_call"](session_id="fixture-session", turn_id="second-turn", sender_id="allowed")
    hooks["on_session_end"](session_id="fixture-session", turn_id="second-turn", interrupted=True)


asyncio.run(webui())
hermes()
