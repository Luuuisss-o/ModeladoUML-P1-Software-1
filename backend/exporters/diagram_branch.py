"""Id handling for design branches (pure). A branch is a separate diagram whose elements have their OWN ids (the API finds a class by
its id across diagrams, so ids must never repeat), plus a map branch_id -> main_id used to compare and merge it with the main diagram."""

import uuid
from copy import deepcopy

CLASS_REFS = ("source_id", "target_id", "association_class_id")
MEMBER_REFS = ("source_endpoint", "target_endpoint")


def _element_ids(snap):
    ids = []
    for item in snap["classes"]:
        ids.append(item["id"]); ids += [m["id"] for m in item["attributes"]] + [m["id"] for m in item["methods"]]
    ids += [r["id"] for r in snap["relations"]]
    return ids


def remap(snap, mapping):
    """The snapshot with every id (and every reference to an id) replaced through `mapping`; ids not in it stay."""
    out = deepcopy(snap)
    get = lambda value: mapping.get(value, value) if value else value
    for item in out["classes"]:
        item["id"] = get(item["id"])
        for bucket in ("attributes", "methods"):
            for member in item[bucket]: member["id"] = get(member["id"])
    for rel in out["relations"]:
        rel["id"] = get(rel["id"])
        for key in CLASS_REFS + MEMBER_REFS: rel[key] = get(rel.get(key))
    return out


def copy_with_new_ids(snap, new_id=lambda: str(uuid.uuid4())):
    """(copy for the branch, id_map branch_id -> main_id)."""
    forward = {old: new_id() for old in _element_ids(snap)}
    return remap(snap, forward), {new: old for old, new in forward.items()}


def to_main_ids(branch_snap, id_map):
    """The branch translated to the main diagram's ids, so the three-way merge can match elements. Elements the branch added keep
    their branch ids (they are new for the main diagram)."""
    return remap(branch_snap, id_map)


def fresh_ids_for_new(merged, known_main_ids, new_id=lambda: str(uuid.uuid4())):
    """After a merge, elements that came from the branch and do not exist in the main diagram still carry branch ids: give them new
    main ids (no id may repeat across diagrams) and return (merged, new id_map entries branch_id -> main_id)."""
    forward = {i: new_id() for i in _element_ids(merged) if i not in known_main_ids}
    return remap(merged, forward), {old: new for old, new in forward.items()}
