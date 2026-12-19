"""The team's fine-tuned model (Gemma 3 1B + LoRA): exact training contract, translation of its tools, memory and endpoints."""
import asyncio
import hashlib
import io
import json
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).parents[1]))

import pytest
from fastapi import HTTPException

from app import mongo_routes
from app.assistant import brain, llm, team_model
from app.assistant.team_model import TEAM_SYSTEM_PROMPT, TeamModelLLM, build_user_message, compact_diagram, gemma_prompt, parse_reply, to_brain_actions
from app.mongo_store import utc_now
from test_chat_order_and_flow_mongo import DIAGRAM_ID, OWNER, make_store

P, C = "11111111-0000-4000-8000-000000000001", "11111111-0000-4000-8000-000000000002"

# Reference case of the training repository (parcial_sw: training/fixtures/context_example.{json,expected.txt}),
# translated to this project's diagram shape. The message must come out byte for byte as the model saw it in training.
FIXTURE_DIAGRAM = {"id": DIAGRAM_ID, "classes": [
    {"id": P, "name": "Persona", "attributes": [{"name": "nombre", "type": "string"}, {"name": "fechaNacimiento", "type": "date"}], "methods": [{"name": "saludar", "return_type": "void"}]},
    {"id": C, "name": "Curso", "attributes": [], "methods": []}],
    "relations": [{"source_id": P, "target_id": C, "type": "association"},
                  {"source_id": C, "target_id": P, "type": "aggregation", "source_multiplicity": "1", "target_multiplicity": "0..*"}]}
FIXTURE_EXPECTED = """Quien pregunta: Bruno Díaz
Entrega de soluciones: DESACTIVADA

Diagrama actual:
Persona(nombre: String, fechaNacimiento: LocalDate; saludar(): void)
Curso()
Persona -[ASSOCIATION]-> Curso
Curso -[AGGREGATION 1 → 0..*]-> Persona

Conversación reciente del equipo:
- Ana Pérez: propongo que Persona sea la clase base
- IA (a Ana Pérez): Ana, creé la clase Curso.

Consultas previas de Bruno Díaz a la IA:
- Bruno Díaz: qué es un atributo derivado?
  IA: Bruno, es un atributo que se calcula a partir de otros.

Consulta actual de Bruno Díaz: agregale un atributo derivado edad"""


def test_the_user_message_matches_the_training_fixture_exactly():
    message = build_user_message(FIXTURE_DIAGRAM, "Bruno Díaz", "agregale un atributo derivado edad", False,
                                 [{"author": "Ana Pérez", "content": "propongo que Persona sea la clase base", "is_ai": False},
                                  {"content": "Ana, creé la clase Curso.", "is_ai": True, "addressed_to": "Ana Pérez"}],
                                 [{"question": "qué es un atributo derivado?", "answer": "Bruno, es un atributo que se calcula a partir de otros."}])
    assert message == FIXTURE_EXPECTED


def test_system_prompt_and_gemma_template_are_the_trained_ones():
    assert TEAM_SYSTEM_PROMPT.startswith("Sos un integrante más del equipo que diseña un diagrama de clases UML: desarrollador senior, moderador y mentor")
    assert TEAM_SYSTEM_PROMPT.endswith('{"say": "texto para quien pregunta", "actions": [{"tool": "...", "args": {...}}]}')
    assert gemma_prompt("S", "U") == "<start_of_turn>user\nS\n\nU<end_of_turn>\n<start_of_turn>model\n", "Gemma 3 has no system role"
    assert compact_diagram({"classes": [], "relations": []}) == "(vacío)"


@pytest.mark.parametrize("raw, expected", [
    ('{"say": "Ana, listo.", "actions": [{"tool": "create_class", "args": {"name": "Pago"}}]}', ("Ana, listo.", [{"tool": "create_class", "args": {"name": "Pago"}}])),
    ('```json\n{"say": "Ana, ok", "actions": []}\n```', ("Ana, ok", [])),
    ('Claro: {"tool": "create_class", "args": {"name": "X"}} listo', ("", [{"tool": "create_class", "args": {"name": "X"}}])),
    ('{"chat": "hola"}', ("hola", [])),
    ('texto sin json', ("texto sin json", [])),
    ('{"say": "con } en el texto", "actions": []}', ("con } en el texto", [])),
])
def test_the_parser_tolerates_what_a_small_model_writes(raw, expected):
    assert parse_reply(raw) == expected


def test_the_nine_tools_become_brain_actions_with_our_types_and_directions():
    actions, notes = to_brain_actions([
        {"tool": "create_class", "args": {"name": "Pago"}},
        {"tool": "add_attribute", "args": {"class_name": "Pago", "name": "monto", "type": "Double", "required": True}},
        {"tool": "add_attribute", "args": {"class_name": "Pago", "name": "fecha", "type": "LocalDate"}},
        {"tool": "add_method", "args": {"class_name": "Pago", "name": "confirmar", "return_type": "Boolean"}},
        {"tool": "create_relation", "args": {"from_class": "DetalleVenta", "to_class": "Venta", "type": "COMPOSITION", "src_multiplicity": "0..N", "dst_multiplicity": "1"}},
        {"tool": "create_relation", "args": {"from_class": "A", "to_class": "B", "type": "RARA"}},
        {"tool": "rename_class", "args": {"class_name": "A", "new_name": "B"}},
        {"tool": "delete_relation", "args": {"from_class": "C", "to_class": "D"}},
        {"tool": "delete_attribute", "args": {"class_name": "Pago", "attribute_name": "monto"}},
        {"tool": "volar", "args": {}},
    ])
    assert actions[:5] == [
        {"action": "create_class", "class_name": "Pago"},
        {"action": "add_attribute", "class_name": "Pago", "attribute_name": "monto", "attribute_type": "decimal"},
        {"action": "add_attribute", "class_name": "Pago", "attribute_name": "fecha", "attribute_type": "date"},
        {"action": "add_method", "class_name": "Pago", "method_name": "confirmar", "return_type": "boolean"},
        {"action": "create_relation", "source_class_name": "DetalleVenta", "target_class_name": "Venta", "relation_type": "composition",
         "source_multiplicity": "0..*", "target_multiplicity": "1"}], "part -> whole, with its multiplicities normalized (0..N -> 0..*)"
    assert actions[5]["relation_type"] == "association", "unknown relation types fall back to association (rule 4 of the prompt)"
    assert [a["action"] for a in actions[6:]] == ["rename_class", "delete_relation"], "destructive ones reach the brain, which refuses them"
    assert notes == ["Eliminar el atributo monto de Pago lo tenés que hacer vos desde el editor", "No reconocí una acción del modelo (volar)"]


class FakeOllama:
    def __init__(self, response="", models=("uml-equipo:latest",), fail=None):
        self.response, self.models, self.fail, self.requests = response, models, fail, []

    def __call__(self, request, timeout=None):
        self.requests.append((request.full_url, json.loads(request.data) if request.data else None))
        if self.fail: raise self.fail
        body = {"models": [{"name": n} for n in self.models]} if request.full_url.endswith("/api/tags") else {"response": self.response}
        return io.BytesIO(json.dumps(body).encode())


def test_the_model_is_called_raw_with_the_training_template_and_answers_in_brain_shape():
    fake = FakeOllama('{"say": "Bruno, un atributo derivado se calcula a partir de otros (/edad).", "actions": []}')
    model = TeamModelLLM(url="http://ollama:11434", model="uml-equipo", timeout_ms=1000, opener=fake)
    result = model.answer(FIXTURE_DIAGRAM, "Bruno Díaz", "qué es un atributo derivado?", False)
    assert result == {"intent": "explain", "reply": "Bruno, un atributo derivado se calcula a partir de otros (/edad).", "actions": [], "endpoints": [], "notes": []}
    ((url, body),) = fake.requests
    assert url == "http://ollama:11434/api/generate" and body["raw"] is True and body["model"] == "uml-equipo"
    assert body["prompt"].startswith("<start_of_turn>user\nSos un integrante más del equipo") and body["prompt"].endswith("<end_of_turn>\n<start_of_turn>model\n")
    assert "Consulta actual de Bruno Díaz: qué es un atributo derivado?" in body["prompt"] and body["options"]["stop"] == ["<end_of_turn>"]
    assert model.label == "Modelo propio · uml-equipo" and model.provider == "equipo"


def test_failures_and_status_of_the_team_model():
    with pytest.raises(llm.LLMError): TeamModelLLM(opener=FakeOllama(fail=ConnectionRefusedError())).answer({}, "A", "q", False)
    with pytest.raises(llm.LLMError): TeamModelLLM(opener=FakeOllama("")).answer({}, "A", "q", False)
    assert TeamModelLLM(model="uml-equipo", opener=FakeOllama()).status() == (True, "Lista")
    assert TeamModelLLM(model="uml-equipo", opener=FakeOllama(models=("qwen2.5:3b",))).status()[0] is False
    assert isinstance(llm.get_llm("equipo"), TeamModelLLM) and "equipo" in llm.AI_PROVIDERS


# ---- brain: memory and full turn ----

def test_hybrid_memory_keeps_the_requester_thread_apart_from_the_team(monkeypatch):
    store, diagram = make_store()
    store.users.documents.append({"id": 9, "name": "Ana Pérez", "email": "ana@example.test", "role": "editor", "active": True})
    t = utc_now()
    def msg(i, uid, kind, content, reply_to=None): return {"id": f"m{i}", "diagram_id": DIAGRAM_ID, "channel": "diseno", "author_user_id": uid, "author_kind": kind, "content": content, "reply_to_id": reply_to, "created_at": t.replace(microsecond=i * 1000)}
    for row in (msg(1, 9, "user", "@ia creá Curso"), msg(2, None, "ai", "Ana, creé Curso.", "m1"),
                msg(3, 7, "user", "@ia qué es un atributo derivado?"), msg(4, None, "ai", "Owner, se calcula a partir de otros.", "m3"),
                msg(5, 7, "user", "@ia agregale edad derivada")):
        store.chat_messages.insert_one(row)
    team, history = brain._team_memory(store, diagram, {"id": "m5", "channel": "diseno"}, OWNER)
    assert team[0] == {"is_ai": False, "author": "Ana Pérez", "content": "@ia creá Curso"}
    assert team[1] == {"is_ai": True, "addressed_to": "Ana Pérez", "content": "Ana, creé Curso."}
    assert history == [{"question": "qué es un atributo derivado?", "answer": "Owner, se calcula a partir de otros."}], "only the requester's own questions, without @ia"
    assert all(item.get("content") != "@ia agregale edad derivada" for item in team), "the current question is not repeated as context"


def test_a_turn_with_the_team_model_proposes_its_changes_and_shows_its_name(monkeypatch):
    store, _ = make_store()
    events = []
    async def publish(did, event, payload): events.append((event, payload))
    monkeypatch.setattr(mongo_routes.legacy, "publish", publish)
    fake = TeamModelLLM(model="uml-equipo", opener=FakeOllama(json.dumps({"say": "Owner, dejo propuesto el teléfono en Customer.",
        "actions": [{"tool": "add_attribute", "args": {"class_name": "Customer", "name": "telefono", "type": "String"}},
                    {"tool": "delete_method", "args": {"class_name": "Customer", "method_name": "x"}}]})))
    monkeypatch.setattr(brain, "get_llm", lambda provider=None: fake if provider == "equipo" else None)
    trigger = {"id": "q1", "diagram_id": DIAGRAM_ID, "channel": "diseno", "content": "@ia agregale telefono", "created_at": utc_now(), "author_kind": "user", "author_user_id": 7, "ai_provider": "equipo"}
    store.chat_messages.insert_one(trigger)
    asyncio.run(brain._handle_mongo_turn(store, DIAGRAM_ID, "q1", 7))
    reply = next(m for m in store.chat_messages.documents if m.get("author_kind") == "ai")
    assert reply["ai_model"] == "Modelo propio · uml-equipo"
    assert "Owner, dejo propuesto el teléfono en Customer." in reply["content"] and "Propuesta pendiente de aprobación" in reply["content"]
    assert "Eliminar el método x de Customer lo tenés que hacer vos desde el editor" in reply["content"]
    (proposal,) = [p for p in store.ai_proposals.documents if p["status"] == "pending"]
    assert proposal["actions"] == [{"action": "add_attribute", "class_name": "Customer", "attribute_name": "telefono", "attribute_type": "string"}]


# ---- model file for the phones ----

def test_the_phone_gets_metadata_and_the_file_with_its_sha256(monkeypatch, tmp_path):
    path = tmp_path / "assistant.gguf"
    monkeypatch.setattr(mongo_routes.legacy.settings, "TEAM_MODEL_PATH", str(path)); mongo_routes._team_model_hash.clear()
    assert mongo_routes.mongo_team_model(OWNER)["available"] is False
    with pytest.raises(HTTPException) as error: mongo_routes.mongo_team_model_download(OWNER)
    assert error.value.status_code == 404
    path.write_bytes(b"GGUF-fake-weights")
    info = mongo_routes.mongo_team_model(OWNER)
    assert info["available"] and info["size"] == 17 and info["sha256"] == hashlib.sha256(b"GGUF-fake-weights").hexdigest() and info["name"] == "uml-equipo"
    response = mongo_routes.mongo_team_model_download(OWNER)
    assert response.path == str(path) and response.media_type == "application/octet-stream"
