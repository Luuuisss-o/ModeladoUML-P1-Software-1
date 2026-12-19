"""Pure diff and three-way merge of class diagrams (timeline comparison and design branches)."""
import sys
from copy import deepcopy
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1]))

from exporters.diagram_diff import diff, merge, resolve, snapshot

A, B, C = "a0000000-0000-4000-8000-000000000001", "b0000000-0000-4000-8000-000000000002", "c0000000-0000-4000-8000-000000000003"


def base():
    return snapshot({"title": "Tienda", "classes": [
        {"id": A, "name": "Cliente", "x": 10, "y": 10, "attributes": [{"id": "a1", "name": "nombre", "type": "string"}], "methods": []},
        {"id": B, "name": "Venta", "x": 300, "y": 10, "attributes": [{"id": "b1", "name": "total", "type": "decimal"}], "methods": [{"id": "bm", "name": "pagar", "return_type": "void"}]}],
        "relations": [{"id": "r1", "source_id": A, "target_id": B, "type": "association", "source_multiplicity": "1", "target_multiplicity": "0..*"}]})


def cls(snap, cid): return next(c for c in snap["classes"] if c["id"] == cid)


def test_a_move_is_not_a_design_change():
    after = base(); cls(after, A)["x"] = 999
    changes = diff(base(), after)
    assert changes["classes"]["moved"] == [A] and not changes["design_changed"]
    assert changes["summary"] == ["Se reubicaron 1 clase(s)"]


def test_the_diff_describes_every_kind_of_change_in_spanish():
    after = base()
    cls(after, A)["name"] = "Comprador"
    cls(after, A)["attributes"].append({"id": "a2", "name": "email", "type": "string"})
    cls(after, B)["attributes"][0]["type"] = "long"
    cls(after, B)["methods"] = []
    after["classes"].append({"id": C, "name": "Pago", "x": 0, "y": 0, "is_association": False, "attributes": [], "methods": []})
    after["relations"][0]["target_multiplicity"] = "1..*"
    after["relations"].append({"id": "r2", "source_id": C, "target_id": B, "type": "composition", "label": None, "source_multiplicity": "0..*", "target_multiplicity": "1",
                               "association_class_id": None, "source_endpoint": None, "target_endpoint": None, "source_endpoint_type": "class", "target_endpoint_type": "class"})
    changes = diff(base(), after)
    assert changes["design_changed"] and [c["name"] for c in changes["classes"]["added"]] == ["Pago"]
    assert changes["summary"] == [
        "Se agregó la clase Pago",
        "La clase Cliente pasó a llamarse Comprador",
        "Se agregó el atributo email: string a Comprador",
        "Se modificó el atributo total de Venta (type: decimal → long)",
        "Se eliminó el método pagar de Venta",
        "Se agregó la relación Pago → Venta (composition 0..* → 1)",
        "Se modificó la relación Comprador → Venta (association 1 → 0..*) → Comprador → Venta (association 1 → 1..*)",
    ]


def test_changes_on_different_elements_combine_without_conflicts():
    main, branch = base(), base()
    cls(main, A)["attributes"].append({"id": "a2", "name": "email", "type": "string"})       # main adds to Cliente
    cls(branch, B)["attributes"][0]["type"] = "long"                                         # branch changes Venta
    branch["classes"].append({"id": C, "name": "Pago", "x": 0, "y": 0, "is_association": False, "attributes": [], "methods": []})
    branch["relations"][0]["target_multiplicity"] = "1..*"                                  # branch fixes a multiplicity
    merged, conflicts = merge(base(), main, branch)
    assert conflicts == []
    assert [a["name"] for a in cls(merged, A)["attributes"]] == ["nombre", "email"]
    assert cls(merged, B)["attributes"][0]["type"] == "long" and cls(merged, C)["name"] == "Pago"
    assert merged["relations"][0]["target_multiplicity"] == "1..*"


def test_the_same_field_changed_differently_is_a_conflict_and_the_person_decides():
    main, branch = base(), base()
    cls(main, B)["attributes"][0]["type"] = "long"
    cls(branch, B)["attributes"][0]["type"] = "integer"
    cls(main, A)["x"], cls(branch, A)["x"] = 1, 2   # positions never conflict: main's layout stays
    merged, conflicts = merge(base(), main, branch)
    (item,) = conflicts
    assert item["kind"] == "attribute.type" and item["main"] == "long" and item["branch"] == "integer"
    assert cls(merged, A)["x"] == 1
    assert cls(resolve(merged, conflicts, {item["id"]: "branch"}, main, branch), B)["attributes"][0]["type"] == "integer"
    assert cls(resolve(merged, conflicts, {}, main, branch), B)["attributes"][0]["type"] == "long", "unresolved keeps main"


def test_delete_on_one_side_and_edit_on_the_other_is_a_conflict():
    main, branch = base(), base()
    main["classes"] = [c for c in main["classes"] if c["id"] != B]; main["relations"] = []
    cls(branch, B)["attributes"].append({"id": "b2", "name": "fecha", "type": "date"})
    merged, conflicts = merge(base(), main, branch)
    assert [c["kind"] for c in conflicts] == ["class"]
    deleted = resolve(merged, conflicts, {conflicts[0]["id"]: "main"}, main, branch)
    assert B not in {c["id"] for c in deleted["classes"]} and deleted["relations"] == []
    kept = resolve(merged, conflicts, {conflicts[0]["id"]: "branch"}, main, branch)
    assert [a["name"] for a in cls(kept, B)["attributes"]] == ["total", "fecha"]


def test_a_deletion_the_other_side_did_not_touch_simply_applies():
    main, branch = base(), base()
    branch["classes"] = [c for c in branch["classes"] if c["id"] != B]; branch["relations"] = []
    merged, conflicts = merge(base(), main, branch)
    assert conflicts == [] and [c["id"] for c in merged["classes"]] == [A] and merged["relations"] == []


def test_two_classes_with_the_same_name_and_orphan_relations_are_reported():
    main, branch = base(), base()
    main["classes"].append({"id": "m-pago", "name": "Pago", "x": 0, "y": 0, "is_association": False, "attributes": [], "methods": []})
    branch["classes"].append({"id": C, "name": "pago", "x": 0, "y": 0, "is_association": False, "attributes": [], "methods": []})
    main["classes"] = [c for c in main["classes"] if c["id"] != A]; main["relations"] = []
    branch["relations"].append({"id": "r9", "source_id": A, "target_id": C, "type": "association", "label": None, "source_multiplicity": None, "target_multiplicity": None,
                                "association_class_id": None, "source_endpoint": None, "target_endpoint": None, "source_endpoint_type": "class", "target_endpoint_type": "class"})
    merged, conflicts = merge(base(), main, branch)
    kinds = sorted(c["kind"] for c in conflicts)
    assert kinds == ["class.duplicate_name", "relation.orphan"]
    resolved = resolve(merged, conflicts, {next(c["id"] for c in conflicts if c["kind"] == "class.duplicate_name"): "branch"}, main, branch)
    assert sorted(c["name"] for c in resolved["classes"]) == ["Venta", "pago"]
