"""Snapshots, differences and three-way merge of UML class diagrams (pure: no database, no web framework).

Used by the design timeline (compare two versions) and by design branches (what changed in a branch, merge it back).
Elements are matched by id: classes, their attributes and methods, and relations.
"""

from copy import deepcopy

CLASS_FIELDS = ("name", "is_association")
POSITION_FIELDS = ("x", "y")
ATTRIBUTE_FIELDS = ("name", "type")
METHOD_FIELDS = ("name", "return_type")
RELATION_FIELDS = ("source_id", "target_id", "type", "label", "source_multiplicity", "target_multiplicity", "association_class_id",
                   "source_endpoint", "target_endpoint", "source_endpoint_type", "target_endpoint_type")


def snapshot(diagram):
    """The design part of a diagram document, normalized: what a version stores and what diffs compare."""
    classes = []
    for item in (diagram or {}).get("classes", []):
        classes.append({
            "id": str(item["id"]), "name": item.get("name", ""), "x": int(item.get("x") or 0), "y": int(item.get("y") or 0),
            "is_association": bool(item.get("is_association", False)),
            "attributes": [{"id": str(a["id"]), "name": a.get("name", ""), "type": a.get("type", "string")} for a in item.get("attributes", [])],
            "methods": [{"id": str(m["id"]), "name": m.get("name", ""), "return_type": m.get("return_type") or m.get("type") or "void"} for m in item.get("methods", [])],
        })
    relations = []
    for rel in (diagram or {}).get("relations", []):
        relations.append({key: (str(rel[key]) if key.endswith("_id") and rel.get(key) else rel.get(key)) for key in ("id",) + RELATION_FIELDS}
                         | {"source_endpoint_type": rel.get("source_endpoint_type", "class"), "target_endpoint_type": rel.get("target_endpoint_type", "class")})
    return {"title": (diagram or {}).get("title", ""), "classes": classes, "relations": relations}


def _by_id(items): return {item["id"]: item for item in items}


def _changed_fields(a, b, fields): return [field for field in fields if a.get(field) != b.get(field)]


def _member_changes(old_items, new_items, fields):
    old, new = _by_id(old_items), _by_id(new_items)
    return {
        "added": [new[i] for i in new if i not in old],
        "removed": [old[i] for i in old if i not in new],
        "changed": [{"before": old[i], "after": new[i], "fields": _changed_fields(old[i], new[i], fields)} for i in new if i in old and _changed_fields(old[i], new[i], fields)],
    }


def diff(before, after):
    """What changed from `before` to `after` (two snapshots). `moved` = only the position changed (not a design change)."""
    old_classes, new_classes = _by_id(before["classes"]), _by_id(after["classes"])
    classes = {"added": [], "removed": [], "changed": [], "moved": []}
    for cid, item in new_classes.items():
        if cid not in old_classes: classes["added"].append(item); continue
        prev = old_classes[cid]
        fields = _changed_fields(prev, item, CLASS_FIELDS)
        attributes = _member_changes(prev["attributes"], item["attributes"], ATTRIBUTE_FIELDS)
        methods = _member_changes(prev["methods"], item["methods"], METHOD_FIELDS)
        if fields or any(attributes.values()) or any(methods.values()):
            classes["changed"].append({"id": cid, "before": prev, "after": item, "fields": fields, "attributes": attributes, "methods": methods})
        elif _changed_fields(prev, item, POSITION_FIELDS):
            classes["moved"].append(cid)
    classes["removed"] = [item for cid, item in old_classes.items() if cid not in new_classes]
    old_rel, new_rel = _by_id(before["relations"]), _by_id(after["relations"])
    relations = {
        "added": [r for rid, r in new_rel.items() if rid not in old_rel],
        "removed": [r for rid, r in old_rel.items() if rid not in new_rel],
        "changed": [{"id": rid, "before": old_rel[rid], "after": r, "fields": _changed_fields(old_rel[rid], r, RELATION_FIELDS)}
                    for rid, r in new_rel.items() if rid in old_rel and _changed_fields(old_rel[rid], r, RELATION_FIELDS)],
    }
    result = {"classes": classes, "relations": relations, "title_changed": before.get("title") != after.get("title")}
    result["design_changed"] = bool(result["title_changed"] or classes["added"] or classes["removed"] or classes["changed"] or any(relations.values()))
    result["summary"] = summarize(result, before, after)
    return result


def _mult(rel):
    source, target = rel.get("source_multiplicity"), rel.get("target_multiplicity")
    return f" {source or '—'} → {target or '—'}" if source or target else ""


def summarize(changes, before, after, limit=40):
    """Spanish lines describing a diff, most important first."""
    names = {c["id"]: c["name"] for c in before["classes"]} | {c["id"]: c["name"] for c in after["classes"]}
    rel_text = lambda r: f"{names.get(r['source_id'], '?')} → {names.get(r['target_id'], '?')} ({r.get('type')}{_mult(r)})"
    lines = [f"Se agregó la clase {c['name']}" for c in changes["classes"]["added"]]
    lines += [f"Se eliminó la clase {c['name']}" for c in changes["classes"]["removed"]]
    for change in changes["classes"]["changed"]:
        before_c, after_c = change["before"], change["after"]
        if "name" in change["fields"]: lines.append(f"La clase {before_c['name']} pasó a llamarse {after_c['name']}")
        if "is_association" in change["fields"]: lines.append(f"{after_c['name']} {'pasó a ser' if after_c['is_association'] else 'dejó de ser'} clase de asociación")
        for kind, label, typ in (("attributes", "el atributo", "type"), ("methods", "el método", "return_type")):
            members = change[kind]
            lines += [f"Se agregó {label} {m['name']}: {m[typ]} a {after_c['name']}" for m in members["added"]]
            lines += [f"Se eliminó {label} {m['name']} de {after_c['name']}" for m in members["removed"]]
            for m in members["changed"]:
                parts = [f"{field}: {m['before'][field]} → {m['after'][field]}" for field in m["fields"]]
                lines.append(f"Se modificó {label} {m['before']['name']} de {after_c['name']} ({', '.join(parts)})")
    lines += [f"Se agregó la relación {rel_text(r)}" for r in changes["relations"]["added"]]
    lines += [f"Se eliminó la relación {rel_text(r)}" for r in changes["relations"]["removed"]]
    for change in changes["relations"]["changed"]:
        lines.append(f"Se modificó la relación {rel_text(change['before'])} → {rel_text(change['after'])}")
    if changes.get("title_changed"): lines.append(f"El diagrama pasó a llamarse {after.get('title')}")
    if changes["classes"]["moved"]: lines.append(f"Se reubicaron {len(changes['classes']['moved'])} clase(s)")
    return lines[:limit]


# ---------------------------------------------------------------- three-way merge (design branches)

def _merge_scalar(base, ours, theirs):
    """(value, conflict): the side that changed wins; both changed to different values is a conflict."""
    if ours == theirs: return ours, False
    if ours == base: return theirs, False
    if theirs == base: return ours, False
    return ours, True


def merge(base, ours, theirs):
    """Three-way merge of snapshots that share ids: `base` (the main diagram when the branch was created), `ours` (the main diagram now)
    and `theirs` (the branch now, translated to main ids). Changes made on only one side are combined; a change both sides made
    differently, or a change on one side to what the other deleted, is a conflict. Returns (merged, conflicts); each conflict carries
    both versions so the person decides ("main" keeps the main diagram's version, "branch" takes the branch's)."""
    merged = {"title": ours["title"], "classes": [], "relations": []}
    conflicts = []
    b_cls, o_cls, t_cls = _by_id(base["classes"]), _by_id(ours["classes"]), _by_id(theirs["classes"])
    names = {c["id"]: c["name"] for c in base["classes"] + ours["classes"] + theirs["classes"]}

    def conflict(kind, element_id, text, main_value, branch_value):
        conflicts.append({"id": f"{kind}:{element_id}", "kind": kind, "element_id": element_id, "text": text, "main": main_value, "branch": branch_value})

    for cid in list(o_cls) + [i for i in t_cls if i not in o_cls]:
        b, o, t = b_cls.get(cid), o_cls.get(cid), t_cls.get(cid)
        if b is None:  # added on one side (ids are unique, so never on both)
            merged["classes"].append(deepcopy(o or t)); continue
        if o is None and t is None: continue
        if o is None or t is None:  # deleted on one side
            kept = t if o is None else o
            if snapshot_class_equal(kept, b): continue  # the other side did not touch it: the deletion stands
            conflict("class", cid, f"La clase {b['name']} se eliminó en {'el diagrama principal' if o is None else 'la rama'} pero se modificó en {'la rama' if o is None else 'el principal'}",
                     o, t)
            merged["classes"].append(deepcopy(o or t)); continue  # provisional: keep it until resolved
        item = {"id": cid}
        for field in CLASS_FIELDS + POSITION_FIELDS:
            value, clash = _merge_scalar(b.get(field), o.get(field), t.get(field))
            if clash and field in POSITION_FIELDS: clash, value = False, o.get(field)  # positions never block a merge: main's layout stays
            if clash: conflict(f"class.{field}", cid, f"La clase {b['name']}: {field} distinto en el principal ({o.get(field)}) y en la rama ({t.get(field)})", o.get(field), t.get(field))
            item[field] = value
        for kind, fields in (("attributes", ATTRIBUTE_FIELDS), ("methods", METHOD_FIELDS)):
            item[kind] = _merge_members(kind, cid, names.get(cid, "?"), b[kind], o[kind], t[kind], fields, conflict)
        merged["classes"].append(item)

    alive = {c["id"] for c in merged["classes"]}
    b_rel, o_rel, t_rel = _by_id(base["relations"]), _by_id(ours["relations"]), _by_id(theirs["relations"])
    rel_name = lambda r: f"{names.get(r['source_id'], '?')} → {names.get(r['target_id'], '?')}"
    for rid in list(o_rel) + [i for i in t_rel if i not in o_rel]:
        b, o, t = b_rel.get(rid), o_rel.get(rid), t_rel.get(rid)
        if b is None:
            item = deepcopy(o or t)
        elif o is None and t is None:
            continue
        elif o is None or t is None:
            kept = t if o is None else o
            if {k: kept.get(k) for k in RELATION_FIELDS} == {k: b.get(k) for k in RELATION_FIELDS}: continue
            conflict("relation", rid, f"La relación {rel_name(b)} se eliminó en {'el principal' if o is None else 'la rama'} pero se modificó en {'la rama' if o is None else 'el principal'}", o, t)
            item = deepcopy(kept)
        else:
            item = {"id": rid}
            for field in RELATION_FIELDS:
                value, clash = _merge_scalar(b.get(field), o.get(field), t.get(field))
                if clash: conflict(f"relation.{field}", rid, f"La relación {rel_name(b)}: {field} distinto en el principal ({o.get(field)}) y en la rama ({t.get(field)})", o.get(field), t.get(field))
                item[field] = value
        if item["source_id"] not in alive or item["target_id"] not in alive:
            if b is None and t is not None and o is None:  # a relation added in the branch towards a class the main diagram deleted
                conflict("relation.orphan", rid, f"La rama agregó la relación {rel_name(item)}, pero una de sus clases ya no existe en el principal", None, item)
            continue
        if item.get("association_class_id") and item["association_class_id"] not in alive: item["association_class_id"] = None
        merged["relations"].append(item)

    seen = {}
    for item in merged["classes"]:  # two classes with the same name (one added on each side) would break code generation
        key = item["name"].strip().casefold()
        if key in seen and seen[key] != item["id"]:
            conflict("class.duplicate_name", item["id"], f"Hay dos clases llamadas {item['name']} (una del principal y otra de la rama)", seen[key], item["id"])
        seen.setdefault(key, item["id"])
    return merged, conflicts


def snapshot_class_equal(a, b):
    strip = lambda c: {"name": c["name"], "is_association": c.get("is_association"), "attributes": c["attributes"], "methods": c["methods"]}
    return strip(a) == strip(b)


def _merge_members(kind, class_id, class_name, base, ours, theirs, fields, conflict):
    b, o, t = _by_id(base), _by_id(ours), _by_id(theirs)
    label = "el atributo" if kind == "attributes" else "el método"
    result = []
    for mid in list(o) + [i for i in t if i not in o]:
        bm, om, tm = b.get(mid), o.get(mid), t.get(mid)
        if bm is None: result.append(deepcopy(om or tm)); continue
        if om is None and tm is None: continue
        if om is None or tm is None:
            kept = tm if om is None else om
            if all(kept.get(f) == bm.get(f) for f in fields): continue
            conflict(f"{kind[:-1]}", mid, f"En {class_name}, {label} {bm['name']} se eliminó de un lado y se modificó del otro", om, tm)
            result.append(deepcopy(kept)); continue
        member = {"id": mid}
        for field in fields:
            value, clash = _merge_scalar(bm.get(field), om.get(field), tm.get(field))
            if clash: conflict(f"{kind[:-1]}.{field}", mid, f"En {class_name}, {label} {bm['name']}: {field} distinto en el principal ({om.get(field)}) y en la rama ({tm.get(field)})", om.get(field), tm.get(field))
            member[field] = value
        result.append(member)
    return result


def resolve(merged, conflicts, choices, ours, theirs):
    """Apply the person's choice for each conflict ("main" or "branch"). Unresolved conflicts keep the main diagram's version."""
    merged = deepcopy(merged)
    o_cls, t_cls = _by_id(ours["classes"]), _by_id(theirs["classes"])
    o_rel, t_rel = _by_id(ours["relations"]), _by_id(theirs["relations"])
    find_class = lambda cid: next((c for c in merged["classes"] if c["id"] == cid), None)
    for item in conflicts:
        side, kind, eid = choices.get(item["id"], "main"), item["kind"], item["element_id"]
        if kind == "class":
            source = (t_cls if side == "branch" else o_cls).get(eid)
            merged["classes"] = [c for c in merged["classes"] if c["id"] != eid] + ([deepcopy(source)] if source else [])
            if not source: merged["relations"] = [r for r in merged["relations"] if eid not in (r["source_id"], r["target_id"])]
        elif kind.startswith("class.") and kind != "class.duplicate_name":
            target = find_class(eid)
            if target is not None: target[kind.split(".", 1)[1]] = item["branch" if side == "branch" else "main"]
        elif kind == "class.duplicate_name":
            if side == "branch":  # keep the branch's class, drop main's homonym and its relations
                drop = item["main"]
            else:
                drop = item["branch"]
            merged["classes"] = [c for c in merged["classes"] if c["id"] != drop]
            merged["relations"] = [r for r in merged["relations"] if drop not in (r["source_id"], r["target_id"])]
        elif kind in ("attribute", "method") or kind.split(".")[0] in ("attribute", "method"):
            bucket = "attributes" if kind.startswith("attribute") else "methods"
            for c in merged["classes"]:
                members = c.get(bucket, [])
                for index, m in enumerate(members):
                    if m["id"] != eid: continue
                    if "." in kind:
                        m[kind.split(".", 1)[1]] = item["branch" if side == "branch" else "main"]
                    else:
                        chosen = item["branch" if side == "branch" else "main"]
                        if chosen is None: members.pop(index)
                        else: members[index] = deepcopy(chosen)
                    break
        elif kind == "relation":
            source = (t_rel if side == "branch" else o_rel).get(eid)
            merged["relations"] = [r for r in merged["relations"] if r["id"] != eid] + ([deepcopy(source)] if source else [])
        elif kind.startswith("relation.") and kind != "relation.orphan":
            for r in merged["relations"]:
                if r["id"] == eid: r[kind.split(".", 1)[1]] = item["branch" if side == "branch" else "main"]
        elif kind == "relation.orphan" and side == "branch":
            pass  # its class no longer exists in main: nothing to attach it to
    alive = {c["id"] for c in merged["classes"]}
    merged["relations"] = [r for r in merged["relations"] if r["source_id"] in alive and r["target_id"] in alive]
    return merged
