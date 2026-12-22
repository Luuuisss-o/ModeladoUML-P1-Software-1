"""Local AI: the team's own model served by Ollama, selectable per diagram next to Gemini. No network: Ollama is faked."""
import asyncio
import io
import json
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).parents[1]))

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app import mongo_routes
from app.assistant import brain, llm, local_prompt
from app.collaboration import collaboration
from app.mongo_store import diagram_to_document, utc_now
from test_chat_order_and_flow_mongo import DIAGRAM_ID, OUTSIDER, OWNER, make_store

VIEWER = {"id": 8, "name": "Lectora", "email": "viewer@example.test", "role": "viewer", "active": True}


class FakeOllama:
    """Stands in for urllib.request.urlopen against an Ollama server."""
    def __init__(self, reply=None, models=("qwen2.5:3b",), fail=None):
        self.reply, self.models, self.fail, self.requests = reply, models, fail, []

    def __call__(self, request, timeout=None):
        self.requests.append((request.full_url, request.get_method(), json.loads(request.data) if request.data else None, timeout))
        if self.fail: raise self.fail
        if request.full_url.endswith("/api/tags"): body = {"models": [{"name": name} for name in self.models]}
        else: body = {"message": {"role": "assistant", "content": self.reply if isinstance(self.reply, str) else json.dumps(self.reply)}}
        return io.BytesIO(json.dumps(body).encode())


def local(opener, model="qwen2.5:3b"):
    return llm.OllamaLLM(url="http://ollama:11434/", model=model, timeout_ms=5000, opener=opener)


def test_gemini_schema_is_translated_to_standard_json_schema_for_ollama():
    gemini = {"type": "OBJECT", "properties": {"reply": {"type": "STRING"}, "tags": {"type": "ARRAY", "items": {"type": "STRING", "enum": ["a"]}},
              "note": {"type": "STRING", "nullable": True}}, "required": ["reply"]}
    assert llm.json_schema(gemini) == {"type": "object", "properties": {"reply": {"type": "string"}, "tags": {"type": "array", "items": {"type": "string", "enum": ["a"]}},
                                       "note": {"type": ["string", "null"]}}, "required": ["reply"]}
    assert llm.json_schema(brain.BRAIN_SCHEMA)["type"] == "object", "the real brain schema converts too"
    assert "OBJECT" not in json.dumps(llm.json_schema(brain.BRAIN_SCHEMA)) and "STRING" not in json.dumps(llm.json_schema(brain.BRAIN_SCHEMA))


def test_ollama_generates_structured_json_through_its_chat_api():
    fake = FakeOllama(reply={"intent": "chat", "reply": "Hola, Owner", "actions": []})
    result = local(fake).generate("Eres IA", "Contexto y pedido", {"type": "OBJECT", "properties": {"reply": {"type": "STRING"}}})
    assert result == {"intent": "chat", "reply": "Hola, Owner", "actions": []}
    ((url, method, body, timeout),) = fake.requests
    assert (url, method, timeout) == ("http://ollama:11434/api/chat", "POST", 5.0), "the trailing slash of OLLAMA_URL is tolerated"
    assert body["model"] == "qwen2.5:3b" and body["stream"] is False and body["format"] == {"type": "object", "properties": {"reply": {"type": "string"}}}
    assert body["options"]["num_predict"] == llm.settings.OLLAMA_MAX_TOKENS, "an endless answer would block a slot"
    assert body["messages"] == [{"role": "system", "content": "Eres IA"}, {"role": "user", "content": "Contexto y pedido"}]
    assert local(fake).label == "IA local · qwen2.5:3b" and local(fake).provider == "local"


@pytest.mark.parametrize("fake", [FakeOllama(fail=ConnectionRefusedError()), FakeOllama(fail=TimeoutError()), FakeOllama(reply="no es json"), FakeOllama(reply=["lista"])])
def test_any_ollama_failure_becomes_an_llm_error_so_the_brain_falls_back(fake):
    with pytest.raises(llm.LLMError): local(fake).generate("s", "p", {"type": "OBJECT"})


def test_status_says_whether_the_server_answers_and_has_the_model():
    assert local(FakeOllama(models=("qwen2.5:3b",))).status() == (True, "Lista")
    assert local(FakeOllama(models=("llama3.2:latest",)), model="llama3.2").status()[0], "a model without tag means :latest"
    assert local(FakeOllama(models=("llama3.2:3b",))).status() == (False, "El modelo qwen2.5:3b no está descargado en el servidor de IA local")
    assert local(FakeOllama(fail=ConnectionRefusedError())).status() == (False, "El servidor de IA local no responde")


def test_get_llm_picks_the_diagram_provider_and_local_never_falls_back_to_gemini(monkeypatch):
    monkeypatch.setattr(llm.settings, "GEMINI_API_KEY", "")
    monkeypatch.setattr(llm.settings, "LLM_PROVIDER", "gemini")
    assert isinstance(llm.get_llm("local"), llm.OllamaLLM)
    assert llm.get_llm("gemini") is None and llm.get_llm(None) is None, "no key: Gemini is not available"
    monkeypatch.setattr(llm.settings, "GEMINI_API_KEY", "x"); monkeypatch.setattr(llm, "GeminiLLM", lambda: SimpleNamespace(provider="gemini"))
    assert isinstance(llm.get_llm("local"), llm.OllamaLLM), "even with a Gemini key, a local diagram stays local"
    assert llm.get_llm("gemini").provider == "gemini" and llm.get_llm("otro").provider == "gemini", "unknown values use the default"
    monkeypatch.setattr(llm.settings, "LLM_PROVIDER", "local")
    assert isinstance(llm.get_llm(None), llm.OllamaLLM), "the server default can be the local AI"


def test_providers_status_lists_the_three_and_is_cached(monkeypatch):
    monkeypatch.setattr(llm.settings, "GEMINI_API_KEY", ""); llm._status_cache.update(at=0.0, value=None)
    calls = []
    monkeypatch.setattr(llm.OllamaLLM, "status", lambda self: calls.append(1) or (True, "Lista"))
    from app.assistant import team_model
    monkeypatch.setattr(team_model.TeamModelLLM, "status", lambda self: (False, "El modelo propio no está importado"))
    first = llm.providers_status(now=100.0)
    assert [(p["id"], p["available"]) for p in first] == [("gemini", False), ("local", True), ("equipo", False)]
    assert first[0]["detail"] == "Falta GEMINI_API_KEY en el servidor" and first[1]["model"] == llm.settings.OLLAMA_MODEL
    assert llm.providers_status(now=110.0) is first and len(calls) == 1, "cached for a few seconds"
    llm.providers_status(now=200.0); assert len(calls) == 2
    llm._status_cache.update(at=0.0, value=None)


# ---- brain and chat ----

def turn(store, monkeypatch, provider, model_reply, asked=None):
    events, seen = [], []
    store.diagrams.documents[0]["ai_provider"] = provider
    systems = []
    def generate(system, *_args):
        systems.append(system)
        if isinstance(model_reply, Exception): raise model_reply
        return model_reply
    fake = SimpleNamespace(provider=provider, label="IA local · qwen2.5:3b" if provider == "local" else "Gemini · x", generate=generate, systems=systems)
    monkeypatch.setattr(brain, "get_llm", lambda provider=None: seen.append(provider) or fake)
    async def publish(did, event, payload): events.append((event, payload))
    monkeypatch.setattr(mongo_routes.legacy, "publish", publish)
    trigger = {"id": "8b0e2f6e-0000-4000-8000-000000000001", "diagram_id": DIAGRAM_ID, "channel": "diseno", "content": "@ia hola",
               "created_at": utc_now(), "author_kind": "user", "author_user_id": 7, "ai_provider": asked}
    store.chat_messages.insert_one(trigger)
    asyncio.run(brain._handle_mongo_turn(store, DIAGRAM_ID, trigger["id"], 7))
    reply = next(m for m in store.chat_messages.documents if m.get("author_kind") == "ai")
    turn.systems = systems
    return reply, seen, events


def test_a_local_diagram_is_answered_by_the_local_model_and_the_message_says_so(monkeypatch):
    store, _ = make_store()
    reply, seen, events = turn(store, monkeypatch, "local", {"intent": "chat", "reply": "Hola Owner, soy la IA local", "actions": []})
    assert seen == ["local"]
    assert reply["ai_model"] == "IA local · qwen2.5:3b" and "Hola Owner, soy la IA local" in reply["content"]
    posted = next(payload["message"] for event, payload in events if event == "chat.message")
    assert posted["ai_model"] == "IA local · qwen2.5:3b", "everyone sees which model answered"


def test_when_the_local_model_is_down_the_team_is_told_and_the_rule_parser_answers(monkeypatch):
    store, _ = make_store()
    reply, seen, _ = turn(store, monkeypatch, "local", llm.LLMError("La IA local no respondió"))
    assert seen == ["local"] and reply["ai_model"] is None
    assert "no pude usar la IA local" in reply["content"] and "Ollama" in reply["content"]


# ---- per-diagram settings ----

@pytest.fixture
def settings_env(monkeypatch):
    store, diagram = make_store(); events = []
    store.users.documents.append(VIEWER); diagram["members"] = [{"user_id": 8, "role": "viewer", "active": True}]
    async def publish(diagram_id, event): events.append(event)
    monkeypatch.setattr(collaboration, "publish", publish)
    monkeypatch.setattr(mongo_routes, "_save_diagram", lambda store, d: None)  # the in-memory diagram is the stored one
    monkeypatch.setattr(mongo_routes.legacy.settings, "LLM_PROVIDER", "gemini")
    return SimpleNamespace(store=store, diagram=diagram, events=events)


def put(env, user=OWNER, **fields):
    body = mongo_routes.SettingsBody(**{"ai_enabled": True, "ai_can_edit": True, **fields})
    return asyncio.run(mongo_routes.mongo_set_settings(DIAGRAM_ID, body, env.store, user))


def test_the_owner_switches_the_diagram_to_the_local_ai_and_everyone_is_told(settings_env):
    assert mongo_routes.mongo_get_settings(DIAGRAM_ID, settings_env.store, VIEWER)["ai_provider"] == "gemini", "default: the server's provider"
    result = put(settings_env, ai_provider="local")
    assert result["ai_provider"] == "local" and settings_env.diagram["ai_provider"] == "local"
    assert settings_env.events[-1] == {"event": "ai.settings", **result}
    assert settings_env.store.activity.documents[-1]["summary"] == "Owner cambió la IA del diagrama a la IA local"
    assert put(settings_env, ai_enabled=False)["ai_provider"] == "local", "omitting the provider keeps it"
    assert len(settings_env.store.activity.documents) == 1, "no activity when the provider did not change"


def test_only_the_owner_changes_the_provider_and_only_to_known_values(settings_env):
    with pytest.raises(HTTPException) as error: put(settings_env, user=VIEWER, ai_provider="local")
    assert error.value.status_code == 403
    with pytest.raises(HTTPException): mongo_routes.mongo_get_settings(DIAGRAM_ID, settings_env.store, OUTSIDER)
    with pytest.raises(ValidationError): mongo_routes.SettingsBody(ai_enabled=True, ai_can_edit=True, ai_provider="openai")


def test_the_provider_survives_the_mongo_round_trip():
    document = diagram_to_document({"id": DIAGRAM_ID, "title": "B", "owner_id": 7, "ai_provider": "local", "classes": [], "relations": []})
    assert document["ai_provider"] == "local"
    assert diagram_to_document({"id": DIAGRAM_ID, "title": "B", "owner_id": 7, "classes": [], "relations": []})["ai_provider"] is None


def test_only_the_local_model_gets_the_json_examples(monkeypatch):
    store, _ = make_store()
    turn(store, monkeypatch, "local", {"intent": "chat", "reply": "ok", "actions": []})
    assert turn.systems[0].endswith(brain.LOCAL_HINTS), "the examples go after the normal instructions"
    assert '"action":"add_attribute"' in brain.LOCAL_HINTS and "'actions' va vacío" in brain.LOCAL_HINTS
    store, _ = make_store()
    turn(store, monkeypatch, "gemini", {"intent": "chat", "reply": "ok", "actions": []})
    assert brain.LOCAL_HINTS not in turn.systems[0], "Gemini keeps its original prompt"


def test_a_local_edit_with_actions_becomes_a_proposal_for_the_team(monkeypatch):
    store, _ = make_store()
    action = {"action": "add_attribute", "class_name": "Customer", "attribute_name": "telefono", "attribute_type": "string"}
    reply, _, _ = turn(store, monkeypatch, "local", {"intent": "edit", "reply": "Propongo agregar telefono a Customer.", "actions": [action], "endpoints": []})
    (proposal,) = [p for p in store.ai_proposals.documents if p["status"] == "pending"]
    assert proposal["actions"] == [action] and "Propuesta pendiente de aprobación" in reply["content"]


# ---- choice per message ----

def test_the_member_choice_for_one_message_wins_over_the_diagram_default(monkeypatch):
    store, _ = make_store()
    reply, seen, _ = turn(store, monkeypatch, "gemini", {"intent": "chat", "reply": "Hola desde la IA local", "actions": []}, asked="local")
    assert seen == ["local"], "the diagram says Gemini, but this member asked the local AI"
    store, _ = make_store()
    _, seen, _ = turn(store, monkeypatch, "local", {"intent": "chat", "reply": "ok", "actions": []}, asked="gemini")
    assert seen == ["gemini"]
    store, _ = make_store()
    _, seen, _ = turn(store, monkeypatch, "local", {"intent": "chat", "reply": "ok", "actions": []}, asked=None)
    assert seen == ["local"], "no choice: the diagram default"


def post(store, monkeypatch, content, **fields):
    async def publish(diagram_id, event): pass
    monkeypatch.setattr(collaboration, "publish", publish)
    tasks = SimpleNamespace(added=[], add_task=lambda *args: tasks.added.append(args))
    body = mongo_routes.ChatBody(content=content, **fields)
    return asyncio.run(mongo_routes.mongo_post_chat(DIAGRAM_ID, body, tasks, store, OWNER)), tasks.added


def test_the_chosen_ai_is_stored_on_the_request_and_shown_to_everyone(monkeypatch):
    store, _ = make_store()
    saved, tasks = post(store, monkeypatch, "@ia revisá el diagrama", ai_provider="local")
    assert saved["ai_provider"] == "local" and len(tasks) == 1
    assert store.chat_messages.find_one({"id": saved["id"]})["ai_provider"] == "local"
    plain, tasks = post(store, monkeypatch, "hola equipo", ai_provider="local")
    assert plain["ai_provider"] is None and tasks == [], "a message that does not invoke the AI asks no AI"
    default, _ = post(store, monkeypatch, "@ia hola")
    assert default["ai_provider"] is None, "no choice sent: the diagram default answers"
    with pytest.raises(ValidationError): mongo_routes.ChatBody(content="@ia x", ai_provider="openai")


# ---- several members at once, short prompt ----

def test_members_are_answered_at_the_same_time_up_to_the_configured_slots(monkeypatch):
    store, _ = make_store(); store.diagrams.documents[0]["ai_provider"] = "local"
    monkeypatch.setattr(llm.settings, "OLLAMA_PARALLEL", 2)
    guard, state = threading.Lock(), {"active": 0, "peak": 0, "calls": 0}
    def generate(system, prompt, schema):
        with guard: state["active"] += 1; state["calls"] += 1; state["peak"] = max(state["peak"], state["active"]); number = state["calls"]
        time.sleep(0.05)
        with guard: state["active"] -= 1
        return {"intent": "edit", "reply": "ok", "actions": [{"action": "create_class", "class_name": f"Clase{number}"}]}
    monkeypatch.setattr(brain, "get_llm", lambda provider=None: SimpleNamespace(provider="local", label="IA local", generate=generate))
    async def publish(*_args): pass
    monkeypatch.setattr(mongo_routes.legacy, "publish", publish)
    storing = {"active": 0, "peak": 0}; propose = brain.propose_actions
    async def slow_propose(*args):
        storing["active"] += 1; storing["peak"] = max(storing["peak"], storing["active"]); await asyncio.sleep(0.01)
        try: return await propose(*args)
        finally: storing["active"] -= 1
    monkeypatch.setattr(brain, "propose_actions", slow_propose)
    ids = [f"8b0e2f6e-0000-4000-8000-00000000000{n}" for n in range(4)]
    for mid in ids: store.chat_messages.insert_one({"id": mid, "diagram_id": DIAGRAM_ID, "channel": "diseno", "content": "@ia creá una clase", "created_at": utc_now(), "author_kind": "user", "author_user_id": 7})
    async def run(): await asyncio.gather(*(brain._handle_mongo_turn(store, DIAGRAM_ID, mid, 7) for mid in ids))
    asyncio.run(run())
    assert state["peak"] == 2, "two at a time, never more than the server's slots"
    assert storing["peak"] == 1, "changes of one diagram are still stored one by one"
    assert {m["reply_to_id"] for m in store.chat_messages.documents if m["author_kind"] == "ai"} == set(ids), "everyone gets an answer"
    assert len(store.ai_proposals.documents) == 4


def test_the_local_prompt_is_short_and_starts_with_what_does_not_change(monkeypatch):
    store, diagram = make_store()
    trigger = {"id": "t", "channel": "diseno", "created_at": utc_now(), "content": "x"}
    context = brain.build_context(store, diagram, trigger, OWNER)
    one, two = (local_prompt.local_prompt(context, name, text, True) for name, text in (("Ana", "creá Pago"), ("Luis", "¿qué falta?")))
    assert one.startswith("Diagrama:\nCustomer(email: string)") and one.endswith("Pedido actual de Ana (responde solo a esto): creá Pago")
    shared = one[:one.index("Pedido actual")]
    assert two.startswith(shared), "members asking about the same diagram share the part Ollama already read"
    assert len(one) < len(brain.build_prompt(context, OWNER, "creá Pago", True)), "shorter than the cloud prompt"
    assert "Actividad que no vio" not in one and "Actividad que no vio" in local_prompt.local_prompt(context, "Ana", "¿qué hicieron mientras no estaba?", True)


def test_only_an_edit_may_carry_actions():
    edit, talk = local_prompt.local_schema("diseno", True)["anyOf"]
    assert edit["properties"]["intent"]["enum"] == ["edit"] and "endpoints" not in edit["properties"] and "actions" not in talk["properties"]
    assert "endpoints" in local_prompt.local_schema("desarrollo", True)["anyOf"][0]["properties"]
    assert "actions" not in json.dumps(local_prompt.local_schema("test", False))
    converted = llm.json_schema(local_prompt.local_schema("diseno", True)); assert "OBJECT" not in json.dumps(converted) and len(converted["anyOf"]) == 2


def test_a_cut_answer_keeps_its_text_and_never_its_half_written_actions():
    result = llm.cut_reply('{"intent":"edit","reply":"Propongo \\"Pago\\"","actions":[{"action":"create_cl')
    assert result["reply"].startswith('Propongo "Pago"') and result["actions"] == []
    with pytest.raises(llm.LLMError): llm.cut_reply('{"intent":"ed')
    long = "Una frase completa. " + "x" * local_prompt.REPLY_CHARS
    assert local_prompt.tidy_reply(long) == "Una frase completa." and local_prompt.tidy_reply("Corta") == "Corta"


def test_warm_up_prepares_every_slot_of_both_models_and_retries(monkeypatch):
    monkeypatch.setattr(llm.settings, "OLLAMA_PARALLEL", 3)
    fake = FakeOllama(reply="hola"); local(fake).warm_up("Eres IA")
    assert len(fake.requests) == 3 and all(body["messages"][0]["content"] == "Eres IA" for _, _, body, _ in fake.requests)
    from app.assistant import team_model
    tries = []
    def flaky(self, system):
        tries.append(self.provider)
        if len(tries) == 1: raise ConnectionRefusedError()
    monkeypatch.setattr(llm.OllamaLLM, "warm_up", flaky); monkeypatch.setattr(team_model.TeamModelLLM, "warm_up", flaky)
    assert llm.warm_up(attempts=3, wait=0) and tries == ["local", "equipo", "local"], "only what failed is tried again"
    monkeypatch.setattr(llm.OllamaLLM, "warm_up", lambda self, system: (_ for _ in ()).throw(TimeoutError()))
    assert llm.warm_up(attempts=2, wait=0) is False
