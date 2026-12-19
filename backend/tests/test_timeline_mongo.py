"""Design timeline: a version per saved change, moves grouped, replay data, comparison and restore."""
import asyncio
import sys
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).parents[1]))

import pytest
from fastapi import HTTPException

from app import mongo_routes
from app.collaboration import collaboration
from test_chat_order_and_flow_mongo import CLASS_ID, DIAGRAM_ID, OWNER, make_store

VIEWER = {"id": 8, "name": "Lectora", "email": "viewer@example.test", "role": "viewer", "active": True}


@pytest.fixture
def env(monkeypatch):
    store, diagram = make_store(); events = []
    store.users.documents.append(VIEWER); diagram["members"] = [{"id": 1, "user_id": 8, "role": "viewer", "active": True}]
    diagram["relations"][0].update(source_endpoint_type="class", target_endpoint_type="class")
    async def publish(diagram_id, event): events.append(event)
    monkeypatch.setattr(collaboration, "publish", publish)
    return SimpleNamespace(store=store, diagram=diagram, events=events)


def save(env, change=None):
    if change: change(env.diagram)
    mongo_routes._save_diagram(env.store, env.diagram)


def versions(env): return sorted(env.store.diagram_versions.documents, key=lambda v: v["number"])


def customer(d): return next(c for c in d["classes"] if c["id"] == CLASS_ID)


def test_every_design_change_is_a_version_and_saving_without_changes_records_nothing(env):
    save(env)
    save(env, lambda d: customer(d)["attributes"].append({"id": "11111111-0000-4000-8000-0000000000aa", "name": "phone", "type": "string"}))
    save(env)  # nothing changed
    save(env, lambda d: customer(d).update(name="Client"))
    assert [v["number"] for v in versions(env)] == [1, 2, 3]
    assert [a["name"] for a in versions(env)[1]["snapshot"]["classes"][0]["attributes"]] == ["email", "phone"]


def test_consecutive_moves_are_one_step_but_an_old_move_starts_a_new_one(env):
    save(env)
    save(env, lambda d: customer(d).update(x=100))
    save(env, lambda d: customer(d).update(x=200))
    save(env, lambda d: customer(d).update(x=300))
    assert len(versions(env)) == 2 and versions(env)[1]["positional_only"] and versions(env)[1]["snapshot"]["classes"][0]["x"] == 300
    versions(env)[1]["created_at"] -= timedelta(minutes=5)
    save(env, lambda d: customer(d).update(x=400))
    assert len(versions(env)) == 3


def test_the_timeline_says_what_changed_and_who_did_it(env):
    save(env)
    versions(env)[0]["created_at"] -= timedelta(seconds=5)  # a person takes a while between one change and the next
    env.store.record_activity(DIAGRAM_ID, OWNER, "attribute.created", "attribute", "x", "Owner agregó el atributo phone a Customer")
    save(env, lambda d: customer(d)["attributes"].append({"id": "11111111-0000-4000-8000-0000000000aa", "name": "phone", "type": "string"}))
    steps = mongo_routes.mongo_list_versions(DIAGRAM_ID, False, env.store, VIEWER)
    assert steps[0]["summary"] == ["Versión inicial: 2 clase(s) y 1 relación(es)"] and "snapshot" not in steps[0]
    assert steps[1]["summary"] == ["Se agregó el atributo phone: string a Customer"]
    assert steps[1]["authors"] == ["Owner"] and steps[1]["activity"] == ["Owner agregó el atributo phone a Customer"]
    replay = mongo_routes.mongo_list_versions(DIAGRAM_ID, True, env.store, VIEWER)
    assert [c["name"] for c in replay[1]["snapshot"]["classes"]] == ["Customer", "Order"], "replay carries each state"


def test_a_diagram_from_before_the_timeline_gets_its_first_version_when_opened(env):
    assert versions(env) == []
    steps = mongo_routes.mongo_list_versions(DIAGRAM_ID, False, env.store, OWNER)
    assert len(steps) == 1 and steps[0]["number"] == 1


def test_any_two_versions_can_be_compared(env):
    save(env)
    save(env, lambda d: d["classes"].append({"id": "22222222-0000-4000-8000-000000000001", "name": "Invoice", "x": 0, "y": 0, "attributes": [], "methods": []}))
    save(env, lambda d: customer(d).update(name="Client"))
    result = mongo_routes.mongo_compare_versions(DIAGRAM_ID, 1, 3, env.store, VIEWER)
    assert result["summary"] == ["Se agregó la clase Invoice", "La clase Customer pasó a llamarse Client"]
    assert result["classes"]["added"] == ["22222222-0000-4000-8000-000000000001"] and result["classes"]["changed"] == [CLASS_ID]
    assert result["before"]["classes"][0]["name"] == "Customer" and result["after"]["classes"][0]["name"] == "Client"
    with pytest.raises(HTTPException) as error: mongo_routes.mongo_compare_versions(DIAGRAM_ID, 1, 99, env.store, VIEWER)
    assert error.value.status_code == 404


def test_restoring_brings_the_design_back_as_a_new_version_and_tells_everyone(env):
    save(env)
    save(env, lambda d: customer(d).update(name="Client"))
    restored = asyncio.run(mongo_routes.mongo_restore_version(DIAGRAM_ID, 1, env.store, OWNER))
    assert restored["classes"][0]["name"] == "Customer"
    assert [v["number"] for v in versions(env)] == [1, 2, 3], "the restore is itself a version: it can be undone"
    assert env.events[-1] == {"event": "diagram.restored", "number": 1}
    assert env.store.activity.documents[-1]["summary"] == "Owner restauró la versión 1 del diagrama"
    with pytest.raises(HTTPException) as error: asyncio.run(mongo_routes.mongo_restore_version(DIAGRAM_ID, 2, env.store, VIEWER))
    assert error.value.status_code == 403
