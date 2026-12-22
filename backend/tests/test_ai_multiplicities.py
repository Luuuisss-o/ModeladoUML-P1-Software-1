"""Multiplicities in the AI's relation actions: created with the relation, corrected in place (update_relation), never duplicated."""
import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).parents[1]))

import pytest
from pydantic import ValidationError

from app import mongo_routes
from app.assistant import brain
from app.assistant.relation_reader import read_multiplicities, settle_relations
from app.assistant.schemas import AssistantCommand, normalize_multiplicity
from app.assistant.team_model import to_brain_actions
from app.collaboration import collaboration
from test_chat_order_and_flow_mongo import CLASS_ID, DIAGRAM_ID, ORDER_ID, OWNER, make_store

INVOICE = "22222222-0000-4000-8000-000000000003"


@pytest.fixture
def env(monkeypatch):
    store, diagram = make_store(); events = []
    diagram["classes"].append({"id": INVOICE, "name": "Invoice", "x": 0, "y": 0, "attributes": [], "methods": []})
    diagram["relations"][0].update(source_endpoint_type="class", target_endpoint_type="class")  # as every stored relation has them
    async def publish(diagram_id, event): events.append(event)
    monkeypatch.setattr(collaboration, "publish", publish)
    monkeypatch.setattr(mongo_routes, "_save_diagram", lambda store, d: None)  # the in-memory diagram is the stored one
    return SimpleNamespace(store=store, diagram=diagram, events=events)


def relations(env): return env.store.diagram_by_id(DIAGRAM_ID)["relations"]


def apply(env, *actions): return asyncio.run(brain.apply_actions(env.store, OWNER, env.diagram, list(actions)))


@pytest.mark.parametrize("raw, expected", [("1", "1"), ("0..1", "0..1"), ("*", "*"), ("0..*", "0..*"), ("1..*", "1..*"), ("2..5", "2..5"),
                                           ("N", "*"), ("1..n", "1..*"), ("0..N", "0..*"), (" 1 .. * ", "1..*"), ("muchos", "*"), (None, None), ("", None)])
def test_multiplicities_are_normalized_to_what_the_editor_stores(raw, expected):
    assert normalize_multiplicity(raw) == expected


@pytest.mark.parametrize("raw", ["5..2", "*..1", "uno a muchos", "1-*", "abc"])
def test_invalid_multiplicities_are_rejected(raw):
    with pytest.raises(ValueError): normalize_multiplicity(raw)
    with pytest.raises(ValidationError): AssistantCommand(action="update_relation", relation_id="9f9f9f9f-0000-4000-8000-000000000001", source_multiplicity=raw)


def test_a_new_relation_keeps_the_multiplicities_the_ai_gave(env):
    done, skipped, _ = apply(env, {"action": "create_relation", "source_class_name": "Invoice", "target_class_name": "Customer", "relation_type": "association",
                                   "source_multiplicity": "0..N", "target_multiplicity": "1"})
    created = next(r for r in relations(env) if r["source_id"] == INVOICE)
    assert (created["source_multiplicity"], created["target_multiplicity"]) == ("0..*", "1")
    assert done == ["Relacioné Invoice con Customer (association 0..* → 1)"] and skipped == []


def test_creating_a_relation_that_already_exists_corrects_it_instead_of_duplicating(env):
    done, _, _ = apply(env, {"action": "create_relation", "source_class_name": "Customer", "target_class_name": "Order", "relation_type": "association",
                             "source_multiplicity": "1", "target_multiplicity": "0..*"})
    (relation,) = relations(env)
    assert relation["type"] == "association" and (relation["source_multiplicity"], relation["target_multiplicity"]) == ("1", "0..*")
    assert done[0].startswith("Corregí la relación") and "0..*" in done[0]


def test_asking_the_relation_the_other_way_round_flips_it(env):
    apply(env, {"action": "update_relation", "source_class_name": "Order", "target_class_name": "Customer", "relation_type": "composition",
                "source_multiplicity": "0..*", "target_multiplicity": "1"})
    (relation,) = relations(env)
    assert (relation["source_id"], relation["target_id"]) == (ORDER_ID, CLASS_ID), "part -> whole, as asked"
    assert (relation["source_multiplicity"], relation["target_multiplicity"]) == ("0..*", "1")


def test_a_correction_that_changes_nothing_is_skipped_and_one_without_relation_fails(env):
    relations(env)[0].update(source_multiplicity="1", target_multiplicity="0..*")
    done, skipped, _ = apply(env, {"action": "update_relation", "source_class_name": "Customer", "target_class_name": "Order", "source_multiplicity": "1", "target_multiplicity": "0..*"})
    assert done == [] and skipped == ["Sin cambios: la relación ya era así"]
    done, skipped, _ = apply(env, {"action": "update_relation", "source_class_name": "Invoice", "target_class_name": "Order", "target_multiplicity": "1"})
    assert done == [] and skipped == ["No pude aplicar una de las acciones (datos inválidos)"], "nothing to correct between those classes"


def test_proposals_carry_the_multiplicities_and_say_they_correct_the_existing_relation(env):
    env.diagram["ai_requires_approval"] = True
    lines, skipped = asyncio.run(brain.propose_actions(env.store, OWNER, env.diagram, [
        {"action": "create_relation", "source_class_name": "Invoice", "target_class_name": "Order", "relation_type": "composition", "source_multiplicity": "0..N", "target_multiplicity": "1"},
        {"action": "create_relation", "source_class_name": "Customer", "target_class_name": "Order", "relation_type": "association", "source_multiplicity": "1", "target_multiplicity": "1..n"},
    ], "diseno"))
    assert lines == ["Relacionar Invoice con Order (composition 0..* → 1)", "Corregir la relación Customer con Order (association, 1 → 1..*)"] and skipped == []
    (proposal,) = env.store.ai_proposals.documents
    assert proposal["actions"][0]["source_multiplicity"] == "0..*" and proposal["actions"][1]["action"] == "update_relation"
    result = asyncio.run(mongo_routes.mongo_accept_proposal(proposal["id"], env.store, OWNER))
    assert result["status"] == "accepted" and len(result["result"]["done"]) == 2
    by_pair = {(r["source_id"], r["target_id"]): r for r in relations(env)}
    assert (by_pair[(INVOICE, ORDER_ID)]["source_multiplicity"], by_pair[(INVOICE, ORDER_ID)]["target_multiplicity"]) == ("0..*", "1")
    assert by_pair[(CLASS_ID, ORDER_ID)]["target_multiplicity"] == "1..*" and len(relations(env)) == 2, "corrected, not duplicated"


def test_the_team_model_cardinality_fix_becomes_one_correction():
    actions, notes = to_brain_actions([
        {"tool": "delete_relation", "args": {"from_class": "Cliente", "to_class": "Venta"}},
        {"tool": "create_relation", "args": {"from_class": "Venta", "to_class": "Cliente", "type": "ASSOCIATION", "src_multiplicity": "0..*", "dst_multiplicity": "1"}},
        {"tool": "create_relation", "args": {"from_class": "A", "to_class": "B", "type": "ASSOCIATION", "src_multiplicity": "muchísimos", "dst_multiplicity": "1"}},
    ])
    assert actions[0] == {"action": "create_relation", "source_class_name": "Venta", "target_class_name": "Cliente", "relation_type": "association",
                          "source_multiplicity": "0..*", "target_multiplicity": "1"}, "the delete of the same pair is dropped"
    assert "source_multiplicity" not in actions[1] and actions[1]["target_multiplicity"] == "1"
    assert notes == ["Ignoré la multiplicidad inválida «muchísimos»"]


def test_every_model_is_told_to_always_give_multiplicities_with_unambiguous_names():
    assert "MULTIPLICIDADES" in brain.SYSTEM and "cada_origen_tiene" in brain.SYSTEM and "update_relation" in brain.SYSTEM
    assert '"cada_origen_tiene":"0..*"' in brain.LOCAL_HINTS.replace("\\", "") and "update_relation" in brain.LOCAL_HINTS
    from app.assistant.gemini import COMMAND_SCHEMA
    fields = set(COMMAND_SCHEMA["properties"])
    assert {"cada_origen_tiene", "cada_destino_tiene"} <= fields and not {"source_multiplicity", "target_multiplicity"} & fields, "models never see the ambiguous names"
    assert "update_relation" in COMMAND_SCHEMA["properties"]["action"]["enum"]


def test_what_the_models_say_each_side_has_is_stored_in_the_editor_convention(env):
    # 'un Empleado registra muchas Ventas y cada Venta la registra un solo Empleado'
    done, _, _ = apply(env, {"action": "create_relation", "source_class_name": "Invoice", "target_class_name": "Customer", "relation_type": "association",
                             "cada_origen_tiene": "1", "cada_destino_tiene": "0..*"})
    created = next(r for r in relations(env) if r["source_id"] == INVOICE)
    assert (created["source_multiplicity"], created["target_multiplicity"]) == ("0..*", "1"), "each Invoice has 1 Customer; each Customer has 0..* Invoice"
    assert done == ["Relacioné Invoice con Customer (association 0..* → 1)"]


def test_the_context_reads_each_relation_in_plain_spanish(env):
    relations(env)[0].update(source_multiplicity="0..*", target_multiplicity="1")
    trigger = {"id": "t", "diagram_id": DIAGRAM_ID, "channel": "diseno", "content": "@ia hola", "created_at": None}
    context = brain.build_context(env.store, env.store.diagram_by_id(DIAGRAM_ID), trigger, OWNER)
    (relation,) = context["relaciones"]
    assert relation["lectura"] == "cada Customer tiene 1 Order y cada Order tiene 0..* Customer", "source multiplicity sits at the source end"
    relations(env)[0].update(source_multiplicity=None, target_multiplicity=None)
    context = brain.build_context(env.store, env.store.diagram_by_id(DIAGRAM_ID), trigger, OWNER)
    (relation,) = context["relaciones"]
    assert relation["lectura"] == "Customer -> Order sin multiplicidades: conviene definirlas"


# ---- a relation always carries its multiplicities ----

@pytest.mark.parametrize("kind, given, expected", [
    ("association", {}, ("1", "0..*")), ("aggregation", {}, ("0..*", "1")), ("composition", {}, ("1..*", "1")), ("association", {"source_multiplicity": "0..*"}, ("0..*", "1")),
    ("composition", {"target_multiplicity": "0..1"}, ("1..*", "0..1")), ("inheritance", {"source_multiplicity": "1", "target_multiplicity": "1"}, (None, None)), ("dependency", {}, (None, None))])
def test_a_relation_without_multiplicities_gets_the_usual_ones(env, kind, given, expected):
    apply(env, {"action": "create_relation", "source_class_name": "Invoice", "target_class_name": "Customer", "relation_type": kind, **given})
    created = next(r for r in relations(env) if r["source_id"] == INVOICE)
    assert (created["source_multiplicity"], created["target_multiplicity"]) == expected


def test_a_proposal_with_a_class_that_does_not_exist_yet_also_shows_them(env):
    env.diagram["ai_requires_approval"] = True
    lines, _ = asyncio.run(brain.propose_actions(env.store, OWNER, env.diagram, [
        {"action": "create_class", "class_name": "Payment"},
        {"action": "create_relation", "source_class_name": "Payment", "target_class_name": "Order", "relation_type": "association", "cada_origen_tiene": "1"}], "diseno"))
    assert lines == ["Crear la clase Payment", "Relacionar Payment con Order (association 1 → 1)"]


@pytest.mark.parametrize("request_text, expected", [
    ("un Empleado registra muchas Ventas, relacionalos", ("0..*", "1")), ("cada Venta la registra un solo Empleado", ("0..*", "1")),
    ("relacioná Empleado y Venta: un empleado tiene 1..* ventas y cada venta tiene 0..1 empleado", ("1..*", "0..1")),
    ("un Empleado tiene uno o más Ventas y una Venta tiene varios Empleados", ("1..*", "0..*")), ("muchos Empleados atienden muchas Ventas", ("0..*", "0..*")),
    ("relación uno a muchos entre Empleado y Venta", ("0..*", "1")), ("relación de muchos a muchos entre Venta y Empleado", ("0..*", "0..*")), ("uno a muchos entre Venta y Empleado", ("1", "0..*")),
    ("relacioná Empleado con Venta", (None, None)), ("un Cliente tiene muchas Ventas", (None, None))])
def test_the_multiplicities_are_read_from_the_sentence(request_text, expected):
    assert read_multiplicities(request_text, "Empleado", "Venta") == expected


def test_names_with_several_words_and_accents_are_recognized():
    assert read_multiplicities("una venta tiene muchos detalles venta", "DetalleVenta", "Venta") == (None, None), "a plural in the middle is not guessed"
    assert read_multiplicities("una Categoría tiene muchos Productos", "Producto", "Categoria") == ("1", "0..*")
    assert read_multiplicities("una Venta tiene muchos DetalleVenta", "DetalleVenta", "Venta") == ("1", "0..*")


def test_what_the_member_said_wins_over_a_confused_local_model():
    wrong = {"action": "create_relation", "source_class_name": "Empleado", "target_class_name": "Venta", "relation_type": "composition", "cada_origen_tiene": "1", "cada_destino_tiene": "1"}
    (fixed,), reply = settle_relations([wrong], "un Empleado registra muchas Ventas, relacionalos", "Propongo una composición.")
    assert (fixed["relation_type"], fixed["cada_origen_tiene"], fixed["cada_destino_tiene"]) == ("association", "0..*", "1")
    assert reply == "Propongo una asociación entre Empleado y Venta: cada Empleado tiene 0..* Venta y cada Venta tiene 1 Empleado."
    part = {**wrong, "source_class_name": "DetalleVenta", "cada_destino_tiene": "1..*"}
    assert settle_relations([part], "DetalleVenta es parte de Venta", "ok")[0] == [part], "a correct answer is left alone"
    attribute = {"action": "add_attribute", "class_name": "Venta"}
    assert settle_relations([attribute, wrong], "agregá el atributo x y relacioná", "texto")[1] == "texto", "a reply that also covers other changes is kept"


def test_a_relation_request_keeps_only_relations_and_is_completed_if_the_model_forgot_it():
    names = ["Empleado", "Venta", "DetalleVenta", "Persona"]
    noise = {"action": "create_class", "class_name": "Empleado"}
    (made,), reply = settle_relations([noise], "creá una herencia: Empleado hereda de Persona", "x", names)
    assert made == {"action": "create_relation", "source_class_name": "Empleado", "target_class_name": "Persona", "relation_type": "inheritance"} and reply == "Propongo una herencia: Empleado hereda de Persona."
    (made,), _ = settle_relations([], "DetalleVenta es parte de Venta, relacionalos", "", names)
    assert (made["source_class_name"], made["relation_type"], made["cada_origen_tiene"], made["cada_destino_tiene"]) == ("DetalleVenta", "composition", "1", "1..*")
    twice = [{"action": "create_relation", "source_class_name": a, "target_class_name": b, "relation_type": "association"} for a, b in (("Empleado", "Ventas"), ("Ventas", "Empleado"))]
    (made,), _ = settle_relations(twice, "un Empleado registra muchas Ventas, relacionalos", "", names)
    assert (made["target_class_name"], made["cada_origen_tiene"]) == ("Venta", "0..*"), "plural resolved and the mirrored copy dropped"
    assert settle_relations([], "¿Empleado hereda de Persona?", "r", names) == ([], "r"), "a question changes nothing"
    assert settle_relations([noise], "creá la clase Empleado", "r", names) == ([noise], "r")
    assert settle_relations([], "relacioná todo", "r", names) == ([], "r"), "without two classes there is nothing to complete"


def test_requests_of_others_still_waiting_are_not_mixed_into_the_context():
    rows = [{"id": "a", "author_kind": "user", "content": "@ia creá A"}, {"id": "ra", "author_kind": "ai", "reply_to_id": "a", "content": "ok"},
            {"id": "b", "author_kind": "user", "content": "@ia creá B"}, {"id": "c", "author_kind": "user", "content": "hola"}, {"id": "me", "author_kind": "user", "content": "@ia creá C"}]
    assert [m["id"] for m in brain._without_waiting(rows, "me")] == ["a", "ra", "c", "me"]


def test_malformed_json_from_the_team_model_is_never_shown():
    from app.assistant.team_model import parse_reply
    assert parse_reply('{"say": "Ana, listo.", "actions": [{"tool": "create_relation", "args": {"src_multiplicity": "0..*, "dst": "1"}}]}') == ("Ana, listo.", [])
