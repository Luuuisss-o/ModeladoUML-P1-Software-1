"""Design branches: copy with own ids, preview and three-way merge into the main diagram, repeated merges, conflicts."""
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
from exporters.diagram_branch import copy_with_new_ids, fresh_ids_for_new, remap, to_main_ids
from exporters.diagram_diff import snapshot
from test_chat_order_and_flow_mongo import CLASS_ID, DIAGRAM_ID, ORDER_ID, OWNER, make_store

VIEWER = {"id": 8, "name": "Lectora", "email": "viewer@example.test", "role": "viewer", "active": True}
EDITOR = {"id": 9, "name": "Editora", "email": "editor@example.test", "role": "editor", "active": True}


@pytest.fixture
def env(monkeypatch):
    store, main = make_store(); events = []
    store.users.documents.extend([VIEWER, EDITOR])
    main["members"] = [{"id": 1, "user_id": 8, "role": "viewer", "active": True}, {"id": 2, "user_id": 9, "role": "editor", "active": True}]
    main["relations"][0].update(source_endpoint_type="class", target_endpoint_type="class")
    async def publish(diagram_id, event): events.append(event)
    monkeypatch.setattr(collaboration, "publish", publish)
    return SimpleNamespace(store=store, main=main, events=events)


def branch_of(env, user=OWNER, name="pagos"):
    created = asyncio.run(mongo_routes.mongo_create_branch(DIAGRAM_ID, mongo_routes.BranchBody(name=name), env.store, user))
    return env.store.diagram_by_id(created["id"]), created


def by_name(doc, name): return next(c for c in doc["classes"] if c["name"] == name)


def save(env, doc): mongo_routes._save_diagram(env.store, doc)


def merge(env, branch, choices=None, user=OWNER):
    return asyncio.run(mongo_routes.mongo_merge_branch(branch["id"], mongo_routes.MergeBody(choices=choices or {}), env.store, user))


def test_pure_id_handling_round_trips():
    snap = snapshot(make_store()[1] | {"relations": []})
    copy, id_map = copy_with_new_ids(snap)
    assert {c["id"] for c in copy["classes"]}.isdisjoint({c["id"] for c in snap["classes"]}), "a branch never reuses ids"
    assert to_main_ids(copy, id_map) == snap
    merged, entries = fresh_ids_for_new(remap(copy, {}), known_main_ids=set())
    assert set(entries) == {i for c in copy["classes"] for i in [c["id"]] + [a["id"] for a in c["attributes"]]}


def test_a_branch_is_a_separate_diagram_with_its_own_ids_and_the_same_team(env):
    branch, created = branch_of(env)
    assert created["name"] == "pagos" and created["title"] == "Board · rama pagos" and created["changes"] == 0
    assert {c["name"] for c in branch["classes"]} == {"Customer", "Order"}
    assert by_name(branch, "Customer")["id"] != CLASS_ID, "own ids: editing the branch can never touch the main diagram"
    assert {m["user_id"]: m["role"] for m in branch["members"]} == {8: "viewer", 9: "editor"}
    assert branch["branch"]["of"] == DIAGRAM_ID and env.events[-1] == {"event": "branches.changed", "branch_id": branch["id"], "change": "created"}
    info = mongo_routes.mongo_branch_info(branch["id"], env.store, VIEWER)
    assert info == {"is_branch": True, "of": DIAGRAM_ID, "of_title": "Board", "name": "pagos", "merges": 0}
    assert [b["name"] for b in mongo_routes.mongo_list_branches(DIAGRAM_ID, env.store, VIEWER)] == ["pagos"]


def test_who_can_create_branches(env):
    with pytest.raises(HTTPException) as error: branch_of(env, user=VIEWER)
    assert error.value.status_code == 403
    branch, _ = branch_of(env, user=EDITOR)
    assert branch["owner_id"] == 9 and 7 in {m["user_id"] for m in branch["members"]}, "the main owner always sees branches"
    with pytest.raises(HTTPException) as error: asyncio.run(mongo_routes.mongo_create_branch(branch["id"], mongo_routes.BranchBody(name="x"), env.store, EDITOR))
    assert error.value.status_code == 422
    with pytest.raises(ValidationError): mongo_routes.BranchBody(name="   ")


def test_changes_on_both_sides_merge_and_new_elements_get_main_ids(env):
    branch, _ = branch_of(env)
    by_name(branch, "Order")["attributes"].append({"id": "bbbbbbbb-0000-4000-8000-000000000001", "name": "total", "type": "decimal"})
    branch["classes"].append({"id": "bbbbbbbb-0000-4000-8000-000000000002", "name": "Payment", "x": 0, "y": 0, "attributes": [], "methods": []})
    save(env, branch)
    by_name(env.main, "Customer")["attributes"].append({"id": "11111111-0000-4000-8000-0000000000bb", "name": "phone", "type": "string"})
    save(env, env.main)
    preview = mongo_routes.mongo_merge_preview(branch["id"], env.store, VIEWER)
    assert preview["branch_changes"] == ["Se agregó la clase Payment", "Se agregó el atributo total: decimal a Order"]
    assert preview["main_changes"] == ["Se agregó el atributo phone: string a Customer"]
    assert preview["conflicts"] == [] and preview["can_merge"] is False, "a viewer can look but not merge"
    result = merge(env, branch)
    assert result["changes"] == ["Se agregó la clase Payment", "Se agregó el atributo total: decimal a Order"]
    main = env.store.diagram_by_id(DIAGRAM_ID)
    assert [a["name"] for a in by_name(main, "Customer")["attributes"]] == ["email", "phone"], "main's own change survives"
    assert [a["name"] for a in by_name(main, "Order")["attributes"]] == ["total"]
    assert by_name(main, "Payment")["id"] != "bbbbbbbb-0000-4000-8000-000000000002" and by_name(main, "Order")["attributes"][0]["id"] != "bbbbbbbb-0000-4000-8000-000000000001", "no id repeats across diagrams"
    assert {"event": "diagram.merged", "branch_id": branch["id"]} in env.events
    assert env.store.diagram_by_id(branch["id"])["branch"]["merges"] == 1


def test_a_second_merge_brings_only_what_changed_since_and_does_not_duplicate(env):
    branch, _ = branch_of(env)
    branch["classes"].append({"id": "bbbbbbbb-0000-4000-8000-000000000002", "name": "Payment", "x": 0, "y": 0, "attributes": [], "methods": []})
    save(env, branch); merge(env, branch)
    branch = env.store.diagram_by_id(branch["id"])
    assert merge(env, branch)["changes"] == [], "nothing new"
    by_name(branch, "Payment")["attributes"].append({"id": "bbbbbbbb-0000-4000-8000-000000000003", "name": "amount", "type": "decimal"})
    save(env, branch)
    assert merge(env, env.store.diagram_by_id(branch["id"]))["changes"] == ["Se agregó el atributo amount: decimal a Payment"]
    main = env.store.diagram_by_id(DIAGRAM_ID)
    assert [c["name"] for c in main["classes"]].count("Payment") == 1 and [a["name"] for a in by_name(main, "Payment")["attributes"]] == ["amount"]


def test_a_conflict_blocks_the_merge_until_the_person_chooses(env):
    branch, _ = branch_of(env)
    by_name(branch, "Customer")["attributes"][0]["type"] = "uuid"; save(env, branch)
    by_name(env.main, "Customer")["attributes"][0]["type"] = "long"; save(env, env.main)
    (conflict,) = mongo_routes.mongo_merge_preview(branch["id"], env.store, OWNER)["conflicts"]
    assert conflict["kind"] == "attribute.type" and (conflict["main"], conflict["branch"]) == ("long", "uuid")
    with pytest.raises(HTTPException) as error: merge(env, branch)
    assert error.value.status_code == 409 and "1 conflicto" in error.value.detail
    merge(env, branch, {conflict["id"]: "branch"})
    assert by_name(env.store.diagram_by_id(DIAGRAM_ID), "Customer")["attributes"][0]["type"] == "uuid"
    with pytest.raises(ValidationError): mongo_routes.MergeBody(choices={"x": "ambas"})


def test_merging_needs_edit_rights_on_the_main_diagram(env):
    branch, _ = branch_of(env)
    branch["members"].append({"id": 9, "user_id": 99, "role": "editor", "active": True})
    env.store.users.documents.append({"id": 99, "name": "Ajena", "email": "a@example.test", "role": "editor", "active": True})
    save(env, branch)
    with pytest.raises(HTTPException) as error: merge(env, env.store.diagram_by_id(branch["id"]), user={"id": 99, "name": "Ajena"})
    assert error.value.status_code == 403


def test_main_changes_the_branch_never_had_survive_later_merges(env):
    """Regression: after a merge, main's own changes must not look like deletions made in the branch."""
    branch, _ = branch_of(env)
    by_name(env.main, "Customer")["attributes"].append({"id": "11111111-0000-4000-8000-0000000000cc", "name": "phone", "type": "string"})
    save(env, env.main)
    by_name(branch, "Order")["attributes"].append({"id": "bbbbbbbb-0000-4000-8000-000000000009", "name": "total", "type": "decimal"})
    save(env, branch); merge(env, branch)
    branch = env.store.diagram_by_id(branch["id"])
    assert mongo_routes.mongo_list_branches(DIAGRAM_ID, env.store, OWNER)[0]["changes"] == 0, "right after a merge the branch has nothing new"
    by_name(branch, "Order")["attributes"].append({"id": "bbbbbbbb-0000-4000-8000-00000000000a", "name": "date", "type": "date"})
    save(env, branch)
    assert merge(env, env.store.diagram_by_id(branch["id"]))["changes"] == ["Se agregó el atributo date: date a Order"]
    main = env.store.diagram_by_id(DIAGRAM_ID)
    assert [a["name"] for a in by_name(main, "Customer")["attributes"]] == ["email", "phone"], "main's phone is still there"
    assert [a["name"] for a in by_name(main, "Order")["attributes"]] == ["total", "date"]
