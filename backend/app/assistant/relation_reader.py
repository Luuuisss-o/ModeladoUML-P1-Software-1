"""Reads relations straight from the member's sentence ('un Empleado registra muchas Ventas'). The small local models understand which classes
to relate but often swap the ends or pick a composition nobody mentioned: what the sentence states plainly wins over what they wrote."""

import re

from .parser import normalize
from .schemas import default_multiplicities

LABELS = {"association": "asociación", "aggregation": "agregación", "composition": "composición", "inheritance": "herencia", "dependency": "dependencia"}
# A type other than association needs some word in the request that suggests it.
_EVIDENCE = {
    "aggregation": r"agregacion|\bpartes?\b|\btodo\b|rombo|contien|agrupa|conjunto", "composition": r"compos|compon|compuest|\bpartes?\b|\btodo\b|rombo|contien|consta|incluye|detalle",
    "inheritance": r"hered|heren|\bhij[ao]|\bpadre|tipo de|subclase|superclase|generaliz|especializ|extiend|\bes una?\b", "dependency": r"depend|\busan?\b|utiliz",
}
_QUANTITY = (  # first match wins
    (r"\d+\.\.(?:\d+|\*)|\*", None), (r"(?:cero|0) o (?:mas|much[oa]s|vari[oa]s)|ningun[oa]? o (?:mas|much[oa]s|vari[oa]s)", "0..*"),
    (r"(?:un[oa]?|1) o (?:mas|much[oa]s|vari[oa]s)|al menos un[oa]?|por lo menos un[oa]?", "1..*"),
    (r"(?:cero|0|ningun[oa]?) o un[oa]?|a lo sumo un[oa]?|como maximo un[oa]?|opcionalmente un[oa]?", "0..1"),
    (r"much[oa]s|vari[oa]s", "0..*"), (r"un[oa]? sol[oa]|sol(?:o|amente) un[oa]?|un[oa]? unic[oa]|exactamente un[oa]?|un[oa]?|1", "1"),
)
_ANY = "|".join(f"(?:{pattern})" for pattern, _ in _QUANTITY)
_GAP = r"(?:(?![,;:.](?:\s|$)|\bcada\b)[^\n]){0,40}?"  # stays inside one clause


def _quantity(text):
    return next((value or text for pattern, value in _QUANTITY if re.fullmatch(pattern, text)), None)


def _name(name):
    words = r"\s*".join(map(re.escape, normalize(re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", name)).split()))
    return rf"(?:clase\s+)?{words}(?:e?s)?\b"


def _real_name(written, class_names):
    """'Ventas' for the class Venta: the model copies the plural of the sentence."""
    if written in class_names: return written
    found = [name for name in class_names if re.fullmatch(_name(name), normalize(written))]
    return found[0] if len(found) == 1 else written


def _each_has(text, one, other):
    """How many `other` each `one` has, or None when the sentence does not say it."""
    found = re.search(rf"\b{_name(one)}{_GAP}(?<![\w.*])({_ANY})\s+{_name(other)}", text)
    if found: return _quantity(found.group(1))
    # 'muchos Estudiantes cursan una Materia': the amount in front of the subject belongs to the other end
    found = re.search(rf"(?<![\w.*])(much[oa]s|vari[oa]s)\s+{_name(other)}\s{_GAP}{_name(one)}", text)
    return "0..*" if found else None


def read_multiplicities(request, source, target):
    """(each source has, each target has) as the sentence states it; (None, None) when it does not."""
    text = re.sub(r"\s+", " ", normalize(request))
    if not (re.search(rf"\b{_name(source)}", text) and re.search(rf"\b{_name(target)}", text)): return None, None
    ratio = re.search(r"\b(un[oa]|much[oa]s) a (un[oa]|much[oa]s)\b", text)
    if ratio:
        first_many, second_many = (word.startswith("much") for word in ratio.groups())
        # 'uno a muchos entre Cliente y Venta': one first class, many of the second
        first_has, second_has = "0..*" if second_many else "1", "0..*" if first_many else "1"
        source_first = re.search(rf"\b{_name(source)}", text).start() < re.search(rf"\b{_name(target)}", text).start()
        return (first_has, second_has) if source_first else (second_has, first_has)
    each_source, each_target = _each_has(text, source, target), _each_has(text, target, source)
    if each_source is None and each_target is None: return None, None
    guess = lambda known: "1" if known.endswith("*") else "0..*"
    return each_source or guess(each_target), each_target or guess(each_source)


_ASKS_RELATION = r"relacion|asocia|vincul|conect|hered|heren|extiend|compos|compuest|agregacion|\bparte de\b|depend"
_ASKS_OTHER = r"atribut|campo|metodo|operacion|\bclases?\b(?! de asociacion)|endpoint"
_QUESTION = r"[¿?]|^(?:que|como|cual|cuales|por que|cuando|explica\w*)\b"
_STATES_AMOUNT = r"\d|\*|multiplicidad|cardinalidad"


def _stated_relation(text, class_names):
    """The relation of a request that names exactly two classes, for when the model answers without it."""
    # Longest names first, blanking each one: 'DetalleVenta' must not also count as 'Venta'.
    rest, places = text, []
    for name in sorted(class_names, key=len, reverse=True):
        found = re.search(rf"\b{_name(name)}", rest)
        if found: places.append((found.start(), name)); rest = re.sub(rf"\b{_name(name)}", lambda m: " " * len(m.group()), rest)
    if len(places) != 2: return None
    (_, first), (_, second) = sorted(places)
    kind = next((kind for kind, words in (("inheritance", r"hered|heren|extiend"), ("composition", r"compos|compuest|\bparte de\b"), ("aggregation", r"agregacion"), ("dependency", r"depend")) if re.search(words, text)), "association")
    # Child -> parent and part -> whole; only these wordings say which one is which.
    direct = {"inheritance": r"hereda|extiende", "composition": r"\bparte de\b", "aggregation": r"\bparte de\b"}.get(kind)
    if direct and not re.search(rf"{_name(first)}{_GAP}(?:{direct}){_GAP}{_name(second)}", text): return None
    return {"action": "create_relation", "source_class_name": first, "target_class_name": second, "relation_type": kind}


def settle_relations(actions, request, reply="", class_names=()):
    """The model's actions with the relations corrected by the request. Returns (actions, reply): when the request is only about relations,
    the reply is written from the final actions, so what the chat says is always what the proposal does."""
    text = re.sub(r"\s+", " ", normalize(request))
    is_relation = lambda action: isinstance(action, dict) and action.get("action") in ("create_relation", "update_relation") and action.get("source_class_name") and action.get("target_class_name")
    only_relations = bool(re.search(_ASKS_RELATION, text)) and not re.search(_ASKS_OTHER, text) and not re.search(_QUESTION, text)
    if only_relations:
        relations = [action for action in actions if is_relation(action)]
        stated = None if relations else _stated_relation(text, class_names)
        if relations or stated: actions = relations or [stated]  # attributes or classes nobody asked for are dropped
    settled, lines, pairs = [], [], set()
    for action in actions:
        if not is_relation(action): settled.append(action); continue
        source, target = (_real_name(str(action[key]).strip(), class_names) for key in ("source_class_name", "target_class_name"))
        if frozenset((source, target)) in pairs: continue  # the same relation again, usually written the other way round
        pairs.add(frozenset((source, target)))
        fixed, kind = {**action, "source_class_name": source, "target_class_name": target}, str(action.get("relation_type") or "").lower()
        if kind in _EVIDENCE and not re.search(_EVIDENCE[kind], text): kind = fixed["relation_type"] = "association"
        each_source, each_target = read_multiplicities(request, source, target)
        if not each_source and kind in ("composition", "aggregation") and not re.search(_STATES_AMOUNT, text):
            each_target, each_source = default_multiplicities(kind, None, None)  # nobody gave amounts: the usual part-whole ones, not a guess
        if kind in ("inheritance", "dependency") or each_source:
            for key in ("source_multiplicity", "target_multiplicity", "cada_origen_tiene", "cada_destino_tiene"): fixed.pop(key, None)
        if each_source and kind not in ("inheritance", "dependency"): fixed["cada_origen_tiene"], fixed["cada_destino_tiene"] = each_source, each_target
        settled.append(fixed)
        has_source, has_target = fixed.get("cada_origen_tiene") or fixed.get("target_multiplicity"), fixed.get("cada_destino_tiene") or fixed.get("source_multiplicity")
        if action["action"] == "create_relation": has_target, has_source = default_multiplicities(kind, has_target, has_source)
        detail = f": cada {source} tiene {has_source} {target} y cada {target} tiene {has_target} {source}" if has_source and has_target else ""
        lines.append(f"una herencia: {source} hereda de {target}" if kind == "inheritance" else f"una {LABELS.get(kind, 'relación')} entre {source} y {target}{detail}")
    rewrite = lines and len(lines) == len(settled) and (only_relations or settled != list(actions))
    return settled, "Propongo " + "; ".join(lines) + "." if rewrite else reply
