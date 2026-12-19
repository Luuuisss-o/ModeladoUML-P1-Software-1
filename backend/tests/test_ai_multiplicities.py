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
