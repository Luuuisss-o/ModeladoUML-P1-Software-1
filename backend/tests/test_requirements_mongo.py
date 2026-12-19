"""A3: requirements / user stories linked to classes and AI endpoints, the input of the traceability matrix."""
import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).parents[1]))

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app import mongo_routes
from app.collaboration import collaboration
from app.mongo_store import MongoStore
from test_mongo_store import FakeClient
from test_chat_order_and_flow_mongo import CLASS_ID, CUSTOM_ID, DIAGRAM_ID, FIND_ID, ORDER_ID, OUTSIDER, OWNER, make_store

VIEWER = {"id": 8, "name": "Lectora", "email": "viewer@example.test", "role": "viewer", "active": True}
EDITOR = {"id": 9, "name": "Editor", "email": "editor@example.test", "role": "editor", "active": True}


@pytest.fixture
def env(monkeypatch):
    store, diagram = make_store(); events = []
    store.users.documents.extend([VIEWER, EDITOR])
    counters = {}  # the in-memory fake has no $inc/upsert: stand in for MongoStore.allocate_id (atomic in MongoDB)
    monkeypatch.setattr(store, "allocate_id", lambda name: counters.__setitem__(name, counters.get(name, 0) + 1) or counters[name])
    diagram["members"] = [{"user_id": 8, "role": "viewer", "active": True}, {"user_id": 9, "role": "editor", "active": True}]

    async def publish(diagram_id, event): events.append(event)

    monkeypatch.setattr(collaboration, "publish", publish)
    return SimpleNamespace(store=store, diagram=diagram, events=events)


def create(env, user=OWNER, **fields):
    body = mongo_routes.RequirementBody(**{"title": "Registrar clientes", **fields})
    return asyncio.run(mongo_routes.mongo_create_requirement(DIAGRAM_ID, body, env.store, user))


def update(env, requirement_id, user=OWNER, **fields):
    return asyncio.run(mongo_routes.mongo_update_requirement(requirement_id, mongo_routes.RequirementPatch(**fields), env.store, user))


def test_codes_are_numbered_per_kind_and_never_reused(env):
    first = create(env, class_ids=[CLASS_ID], endpoint_ids=[FIND_ID])
    second = create(env, title="Listar pedidos")
    nfr = create(env, title="Responder en menos de 2 s", kind="no_funcional", priority="alta")
    assert [first["code"], second["code"], nfr["code"]] == ["RF-01", "RF-02", "RNF-01"]
    assert first["class_ids"] == [CLASS_ID] and first["endpoint_ids"] == [FIND_ID] and first["created_by"] == "Owner"
    assert first["status"] == "borrador" and first["priority"] == "media" and nfr["priority"] == "alta"
    asyncio.run(mongo_routes.mongo_delete_requirement(second["id"], env.store, OWNER))
    assert create(env, title="Otro")["code"] == "RF-03", "a deleted code is not handed out again"


def test_list_is_ordered_by_kind_and_number_and_any_member_can_read(env):
    create(env, title="Rendimiento", kind="no_funcional"); create(env, title="A"); create(env, title="B")
    items = mongo_routes.mongo_list_requirements(DIAGRAM_ID, env.store, VIEWER)
    assert [item["code"] for item in items] == ["RF-01", "RF-02", "RNF-01"]
    with pytest.raises(HTTPException) as error: mongo_routes.mongo_list_requirements(DIAGRAM_ID, env.store, OUTSIDER)
    assert error.value.status_code == 403


def test_only_editors_change_requirements(env):
    assert create(env, user=EDITOR)["code"] == "RF-01"
    with pytest.raises(HTTPException) as error: create(env, user=VIEWER)
    assert error.value.status_code == 403
    requirement = create(env)
    for call in (lambda: update(env, requirement["id"], user=VIEWER, status="aprobado"),
                 lambda: asyncio.run(mongo_routes.mongo_delete_requirement(requirement["id"], env.store, VIEWER))):
        with pytest.raises(HTTPException) as error: call()
        assert error.value.status_code == 403


def test_links_must_belong_to_the_diagram_and_duplicates_are_dropped(env):
    with pytest.raises(HTTPException) as error: create(env, class_ids=["00000000-0000-4000-8000-000000000000"])
    assert error.value.status_code == 422 and "clases" in error.value.detail
    with pytest.raises(HTTPException) as error: create(env, endpoint_ids=["00000000-0000-4000-8000-000000000000"])
    assert error.value.status_code == 422 and "endpoints" in error.value.detail
    assert create(env, class_ids=[CLASS_ID, CLASS_ID, ORDER_ID])["class_ids"] == [CLASS_ID, ORDER_ID]


def test_partial_update_keeps_what_was_not_sent(env):
    requirement = create(env, description="Alta de clientes", acceptance="Dado un email válido, se guarda", class_ids=[CLASS_ID])
    updated = update(env, requirement["id"], status="implementado", endpoint_ids=[CUSTOM_ID])
    assert updated["status"] == "implementado" and updated["endpoint_ids"] == [CUSTOM_ID]
    assert updated["class_ids"] == [CLASS_ID] and updated["description"] == "Alta de clientes" and updated["title"] == "Registrar clientes"
    assert update(env, requirement["id"], class_ids=[])["class_ids"] == [], "an empty list unlinks"


def test_changing_the_kind_gives_a_new_code_of_that_kind(env):
    create(env, title="Seguridad", kind="no_funcional")
    requirement = create(env, title="Cifrar contraseñas")
    assert update(env, requirement["id"], kind="no_funcional")["code"] == "RNF-02"


def test_links_to_deleted_classes_or_endpoints_disappear_from_the_answer(env):
    requirement = create(env, class_ids=[CLASS_ID, ORDER_ID], endpoint_ids=[FIND_ID, CUSTOM_ID])
    env.diagram["classes"] = [item for item in env.diagram["classes"] if item["id"] != ORDER_ID]
    env.store.endpoint_specs.delete_one({"id": FIND_ID})
    (item,) = mongo_routes.mongo_list_requirements(DIAGRAM_ID, env.store, OWNER)
    assert item["id"] == requirement["id"] and item["class_ids"] == [CLASS_ID] and item["endpoint_ids"] == [CUSTOM_ID]


def test_changes_are_recorded_and_announced_in_real_time(env):
    requirement = create(env)
    update(env, requirement["id"], status="aprobado")
    asyncio.run(mongo_routes.mongo_delete_requirement(requirement["id"], env.store, OWNER))
    assert [(e["event"], e["change"]) for e in env.events] == [("requirements.changed", "created"), ("requirements.changed", "updated"), ("requirements.changed", "deleted")]
    actions = [a["action"] for a in env.store.activity.documents]
    assert actions == ["requirement.created", "requirement.updated", "requirement.deleted"]
    assert env.store.activity.documents[0]["summary"] == "Owner agregó el requisito RF-01: Registrar clientes"
    with pytest.raises(HTTPException) as error: update(env, requirement["id"], status="aprobado")
    assert error.value.status_code == 404


def test_the_body_is_validated(env):
    for fields in ({"title": "   "}, {"title": "x", "kind": "epica"}, {"title": "x", "priority": "urgente"}, {"title": "x", "status": "hecho"}, {"title": "x" * 161}):
        with pytest.raises(ValidationError): mongo_routes.RequirementBody(**fields)
    assert mongo_routes.RequirementBody(title="  Login  ").title == "Login"
    assert mongo_routes.RequirementPatch().model_dump(exclude_unset=True) == {}
    with pytest.raises(ValidationError): mongo_routes.RequirementPatch(status="hecho")


def test_the_store_indexes_requirements_by_id_and_by_code_within_a_diagram():
    client = FakeClient(); MongoStore("mongodb://unused", "test", client=client).initialize()
    indexes = client.collections["requirements"].indexes
    assert any(options.get("unique") and keys == [("id", 1)] for keys, options in indexes)
    assert any(options.get("unique") and keys == [("diagram_id", 1), ("code", 1)] for keys, options in indexes), "a code identifies one requirement per diagram"


def test_deleting_the_diagram_deletes_its_requirements(env, monkeypatch):
    create(env); create(env, title="Otro")
    monkeypatch.setattr(mongo_routes, "_drop_photos", lambda _id: None)
    deleted = []
    for name in ("chat_messages", "activity", "visits", "deployments", "endpoint_specs", "ai_proposals", "test_runs", "requirements", "diagram_versions"):
        monkeypatch.setattr(getattr(env.store, name), "delete_many", lambda query, name=name: deleted.append((name, query)), raising=False)
    monkeypatch.setattr(env.store.diagrams, "delete_one", lambda query: None)
    mongo_routes.mongo_delete_diagram(DIAGRAM_ID, env.store, OWNER)
    assert ("requirements", {"diagram_id": DIAGRAM_ID}) in deleted, "no orphan requirements left behind"
