"""Reverse engineering: from an existing Java project (a ZIP with its sources, or one .java file) to a class diagram proposal.

Pure and dependency-free (a small structural parser, not a full Java compiler). It understands what a domain model uses:
classes, fields, methods, `extends`, and the JPA annotations that define relations and their multiplicities. When the project
has JPA entities only those are taken (controllers, services and repositories are not part of the domain); otherwise the plain
classes are. The result has the shape of the photo-import proposal, so the same review-and-apply flow adds it to a diagram.
"""

import io
import re
import zipfile

MAX_ZIP_BYTES = 20 * 1024 * 1024
MAX_UNCOMPRESSED = 60 * 1024 * 1024     # zip-bomb guard
MAX_FILES = 3000
MAX_FILE_BYTES = 1024 * 1024
MAX_CLASSES, MAX_MEMBERS, MAX_RELATIONS = 100, 100, 200

JAVA_TYPES = {
    "String": "string", "char": "string", "Character": "string", "CharSequence": "string",
    "int": "integer", "Integer": "integer", "short": "integer", "Short": "integer", "byte": "integer", "Byte": "integer",
    "long": "long", "Long": "long", "BigInteger": "long",
    "double": "decimal", "Double": "decimal", "float": "decimal", "Float": "decimal", "BigDecimal": "decimal",
    "boolean": "boolean", "Boolean": "boolean",
    "LocalDate": "date", "Date": "date",
    "LocalDateTime": "datetime", "Instant": "datetime", "OffsetDateTime": "datetime", "ZonedDateTime": "datetime", "Timestamp": "datetime", "LocalTime": "datetime",
    "UUID": "uuid", "void": "void",
}
COLLECTIONS = {"List", "Set", "Collection", "SortedSet", "LinkedList", "ArrayList", "HashSet", "TreeSet", "LinkedHashSet", "Iterable"}
DOMAIN_ANNOTATIONS = {"Entity", "MappedSuperclass", "Embeddable", "Document", "Table"}
NOT_DOMAIN_ANNOTATIONS = {"RestController", "Controller", "Service", "Repository", "Configuration", "Component", "SpringBootApplication",
                          "ControllerAdvice", "RestControllerAdvice", "Mapper"}
NOT_DOMAIN_SUFFIXES = ("Controller", "Service", "ServiceImpl", "Repository", "Config", "Configuration", "Application", "Dto", "DTO",
                       "Request", "Response", "Mapper", "Test", "Tests", "Exception", "Handler", "Filter", "Util", "Utils")
MODIFIERS = {"public", "protected", "private", "static", "final", "abstract", "transient", "volatile", "synchronized", "native", "default", "strictfp"}


class ReverseError(ValueError):
    pass


# ---------------------------------------------------------------- reading the sources

def java_sources(data, filename):
    """[(path, text)] from a .zip or a single .java file, with the size limits applied."""
    if filename.lower().endswith(".java"):
        if len(data) > MAX_FILE_BYTES: raise ReverseError("El archivo .java supera 1 MB.")
        return [(filename, data.decode("utf-8", errors="replace"))]
    if len(data) > MAX_ZIP_BYTES: raise ReverseError("El ZIP supera los 20 MB.")
    try: archive = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as exc: raise ReverseError("El archivo no es un ZIP válido.") from exc
    entries = [info for info in archive.infolist() if info.filename.endswith(".java") and not info.is_dir()]
    if not entries: raise ReverseError("El ZIP no tiene archivos .java.")
    if len(entries) > MAX_FILES: raise ReverseError(f"El ZIP tiene más de {MAX_FILES} archivos .java.")
    if sum(info.file_size for info in entries) > MAX_UNCOMPRESSED: raise ReverseError("Los fuentes descomprimidos superan los 60 MB.")
    sources = []
    for info in entries:
        if info.file_size > MAX_FILE_BYTES: continue
        path = info.filename.replace("\\", "/")
        if "/test/" in f"/{path}" or "/generated" in path: continue  # tests and generated sources are not the domain
        sources.append((path, archive.read(info).decode("utf-8", errors="replace")))
    return sources


def strip_noise(text):
    """Remove comments and the content of string/char literals (they may contain braces or semicolons)."""
    out, i, n = [], 0, len(text)
    while i < n:
        ch = text[i]
        if text.startswith("/*", i):
            end = text.find("*/", i + 2); i = n if end < 0 else end + 2; out.append(" "); continue
        if text.startswith("//", i):
            end = text.find("\n", i); i = n if end < 0 else end; continue
        if text.startswith('"""', i):
            end = text.find('"""', i + 3); i = n if end < 0 else end + 3; out.append('""'); continue
        if ch in "\"'":
            j = i + 1
            while j < n and text[j] != ch:
                j += 2 if text[j] == "\\" else 1
            out.append(ch + ch); i = j + 1; continue
        out.append(ch); i += 1
    return "".join(out)


def _matching(text, start, open_ch="{", close_ch="}"):
    depth = 0
    for index in range(start, len(text)):
        if text[index] == open_ch: depth += 1
        elif text[index] == close_ch:
            depth -= 1
            if depth == 0: return index
    return len(text) - 1


TYPE_DECL = re.compile(r"((?:@\w+(?:\.\w+)*(?:\s*\([^()]*(?:\([^()]*\)[^()]*)*\))?\s*)*)((?:\b(?:public|protected|private|abstract|final|static|sealed|non-sealed|strictfp)\s+)*)"
                       r"\b(class|interface|enum|record)\s+(\w+)\s*(<[^{]*?>)?\s*(\([^)]*\))?\s*(?:extends\s+([\w.<>,\s?]+?))?\s*(?:implements\s+([\w.<>,\s?]+?))?\s*(?:permits\s+[\w.,\s]+?)?\{")
ANNOTATION = re.compile(r"@(\w+(?:\.\w+)*)\s*(\((?:[^()]|\([^()]*\))*\))?")


def _annotations(header):
    return {m.group(1).split(".")[-1]: (m.group(2) or "") for m in ANNOTATION.finditer(header)}


def _members(body):
    """(kind, header) of each member at the top level of a class body: 'field' (ends with ;) or 'block' (method, initializer,
    inner type: header before a {...} block)."""
    members, start, depth, index = [], 0, 0, 0
    while index < len(body):
        ch = body[index]
        if ch == "{":
            if depth == 0:
                header = body[start:index].strip()
                if header: members.append(("block", header))
                index = _matching(body, index); start = index + 1
            index += 1; continue
        if ch == ";" and depth == 0:
            header = body[start:index].strip()
            if header: members.append(("field", header))
            start = index + 1
        index += 1
    return members


def _split_top(text, sep=","):
    parts, depth, current = [], 0, []
    for ch in text:
        if ch in "<([": depth += 1
        elif ch in ">)]": depth -= 1
        if ch == sep and depth == 0: parts.append("".join(current)); current = []
        else: current.append(ch)
    parts.append("".join(current))
    return [p.strip() for p in parts if p.strip()]


def _base_type(raw):
    """('Order', is_collection) for 'List<Order>', ('String', False) for 'String', element type of arrays too."""
    raw = re.sub(r"\s+", "", raw or "").replace("final", "")
    if raw.endswith("[]"): return raw[:-2].split(".")[-1], True
    match = re.fullmatch(r"([\w.]+)<(.+)>", raw)
    if match:
        outer = match.group(1).split(".")[-1]
        args = _split_top(match.group(2))
        if outer in COLLECTIONS and args: return args[-1].split(".")[-1].split("<")[0], True
        if outer in ("Map", "HashMap", "TreeMap", "LinkedHashMap") and len(args) == 2: return args[1].split(".")[-1].split("<")[0], True
        if outer == "Optional" and args: return args[0].split(".")[-1], False
        return outer, False
    return raw.split(".")[-1], False


def _parse_type(text, path):
    """Every type declared in one source file (inner types included), as dicts."""
    found = []
    for match in TYPE_DECL.finditer(text):
        open_brace = match.end() - 1
        body = text[open_brace + 1:_matching(text, open_brace)]
        annotations, modifiers, kind, name = _annotations(match.group(1)), match.group(2).split(), match.group(3), match.group(4)
        parent = _base_type(match.group(7))[0] if match.group(7) and kind == "class" else None
        fields, methods = [], []
        if kind == "record" and match.group(6):
            for component in _split_top(match.group(6)[1:-1]):
                bits = component.rsplit(None, 1)
                if len(bits) == 2: fields.append({"name": bits[1], "type": bits[0], "annotations": _annotations(bits[0]), "static": False})
        for member_kind, header in _members(body):
            clean_header = ANNOTATION.sub(" ", header)
            words = clean_header.split()
            if not words or words[0] in ("class", "interface", "enum", "record") or any(w in ("class", "interface", "enum", "record") for w in words[:4]): continue
            initializer, paren = clean_header.find("="), clean_header.find("(")
            if paren >= 0 and (initializer < 0 or paren < initializer):  # method or constructor ("= new ArrayList<>()" is a field's value)
                signature = clean_header.split("(", 1)[0].split()
                if len(signature) < 2: continue  # constructor (only the name) or initializer
                method_name, return_type = signature[-1], [w for w in signature[:-1] if w not in MODIFIERS and not w.startswith("<")]
                if not return_type or method_name == name or "static" in signature or not re.fullmatch(r"\w+", method_name): continue
                if member_kind == "field" and kind != "interface" and "abstract" not in signature: continue
                methods.append({"name": method_name, "return": return_type[-1], "params": clean_header.split("(", 1)[1].split(")")[0]})
            elif member_kind == "field" and kind != "interface":
                # the initializer starts at the first "=" AFTER the annotations ("@Column(nullable = false)" has one too)
                decl_clean = ANNOTATION.sub(" ", header).split("=", 1)[0]
                tokens = [t for t in decl_clean.replace(",", " , ").split() if t not in MODIFIERS or t in ("static",)]
                if "static" in tokens or len(tokens) < 2: continue
                head = decl_clean.strip()
                match_field = re.match(r"((?:\b(?:public|protected|private|final|transient|volatile)\s+)*)([\w.<>,?\[\]\s]+?)\s+(\w+)\s*(?:,\s*\w+\s*)*$", head)
                if not match_field: continue
                field_type = match_field.group(2).strip()
                names = [match_field.group(3)] + re.findall(r",\s*(\w+)", head[match_field.end(2):])
                for field_name in dict.fromkeys(names):
                    fields.append({"name": field_name, "type": field_type, "annotations": _annotations(header), "static": False})
        found.append({"name": name, "kind": kind, "annotations": annotations, "abstract": "abstract" in modifiers, "parent": parent,
                      "fields": fields, "methods": methods, "path": path})
    return found


# ---------------------------------------------------------------- building the diagram proposal

def _is_domain_candidate(item):
    if item["kind"] in ("interface", "enum") or set(item["annotations"]) & NOT_DOMAIN_ANNOTATIONS: return False
    return not item["name"].endswith(NOT_DOMAIN_SUFFIXES)


def _arg(annotation_args, key):
    match = re.search(rf"\b{key}\s*=\s*([^,)]+)", annotation_args or "")
    return match.group(1).strip().strip('"') if match else None


def _is_getter_or_setter(method, field_names):
    match = re.fullmatch(r"(get|set|is)([A-Z]\w*)", method["name"])
    return bool(match) and (match.group(2)[:1].lower() + match.group(2)[1:]) in field_names


def reverse_engineer(sources, project_name="Proyecto importado"):
    """VisionProposal-shaped dict from [(path, text)]."""
    warnings, types = [], {}
    for path, text in sources:
        for item in _parse_type(strip_noise(text), path):
            if item["name"] in types: warnings.append(f"Hay dos tipos llamados {item['name']}: se tomó el de {types[item['name']]['path']}.")
            else: types[item["name"]] = item
    if not types: raise ReverseError("No se encontraron clases Java en los archivos.")
    enums = {name for name, item in types.items() if item["kind"] == "enum"}
    entities = {name for name, item in types.items() if set(item["annotations"]) & DOMAIN_ANNOTATIONS and item["kind"] in ("class", "record")}
    if entities:
        chosen = set(entities)
        for name in list(entities):  # superclasses of entities belong to the model even without annotations
            parent = types[name]["parent"]
            while parent in types and parent not in chosen and types[parent]["kind"] == "class":
                chosen.add(parent); parent = types[parent]["parent"]
        jpa = True
    else:
        chosen = {name for name, item in types.items() if _is_domain_candidate(item)}
        jpa = False
        warnings.append("No se encontraron entidades JPA: se importaron las clases del proyecto que no son controladores, servicios ni repositorios.")
    skipped = sorted(set(types) - chosen - enums)
    if skipped: warnings.append(f"Se omitieron {len(skipped)} tipo(s) que no son del modelo de dominio (p. ej. {', '.join(skipped[:4])}).")
    if len(chosen) > MAX_CLASSES:
        warnings.append(f"El proyecto tiene {len(chosen)} clases de dominio: se importan las primeras {MAX_CLASSES}.")
        chosen = set(sorted(chosen)[:MAX_CLASSES])

    ordered = sorted(chosen)
    ids = {name: f"class-{index + 1}" for index, name in enumerate(ordered)}
    classes, relations, seen_pairs = [], [], {}

    def add_relation(source, target, kind, source_mult, target_mult, label=None, confidence=1.0):
        key = frozenset((source, target)) if kind not in ("inheritance",) else (source, target, kind)
        if key in seen_pairs:
            previous = seen_pairs[key]
            if kind == "composition" and previous["type"] in ("association", "aggregation"):  # cascade on the other side upgrades it
                previous.update(type="composition", source=source, target=target, source_id=ids[source], target_id=ids[target],
                                source_multiplicity=source_mult, target_multiplicity=target_mult)
            return
        relation = {"id": f"relation-{len(relations) + 1}", "source": source, "target": target, "source_id": ids[source], "target_id": ids[target],
                    "type": kind, "label": label, "source_multiplicity": source_mult, "target_multiplicity": target_mult, "selected": True, "confidence": confidence}
        relations.append(relation); seen_pairs[key] = relation

    for name in ordered:
        item = types[name]
        field_names = {f["name"] for f in item["fields"]}
        attributes, methods = [], []
        for field in item["fields"]:
            ann = field["annotations"]
            if {"Id", "EmbeddedId", "Version", "Transient"} & set(ann) or field["name"] in ("id", "serialVersionUID"): continue
            target, many = _base_type(field["type"])
            if target in chosen and target != name or (target == name and set(ann) & {"ManyToOne", "OneToMany", "OneToOne", "ManyToMany"}):
                if "ManyToOne" in ann:
                    optional = _arg(ann["ManyToOne"], "optional")
                    required = optional == "false" or _arg(ann.get("JoinColumn", ""), "nullable") == "false"
                    add_relation(name, target, "association", "0..*", "1" if required else "0..1", field["name"])
                elif "OneToMany" in ann:
                    args = ann["OneToMany"]
                    whole_owns = "ALL" in (args or "") and "orphanRemoval" in (args or "") and _arg(args, "orphanRemoval") == "true"
                    # the many side (target) is the part; it relates to ONE of this class
                    add_relation(target, name, "composition" if whole_owns else "association", "0..*", "1", field["name"])
                elif "OneToOne" in ann:
                    if _arg(ann["OneToOne"], "mappedBy"):
                        add_relation(target, name, "association", "0..1", "1", field["name"])
                    else:
                        add_relation(name, target, "association", "0..1", "0..1" if _arg(ann["OneToOne"], "optional") != "false" else "1", field["name"])
                elif "ManyToMany" in ann:
                    add_relation(name, target, "association", "*", "*", field["name"])
                elif "Embedded" in ann or ("Embeddable" in types.get(target, {}).get("annotations", {})):
                    add_relation(target, name, "composition", "1", "1", field["name"])
                elif not jpa:
                    add_relation(name, target, "association", "*" if not many else "0..1", "0..*" if many else "0..1", field["name"], 0.6)
                continue
            if target in enums: attributes.append({"name": field["name"], "type": "string", "selected": True, "confidence": 0.9}); continue
            if many:
                warnings.append(f"{name}.{field['name']}: colección de {target}, que no es una clase del modelo; se importó como texto.")
                attributes.append({"name": field["name"], "type": "string", "selected": True, "confidence": 0.5}); continue
            mapped = JAVA_TYPES.get(target)
            if mapped is None: warnings.append(f"{name}.{field['name']}: tipo {target} desconocido, se importó como string.")
            attributes.append({"name": field["name"], "type": mapped or "string", "selected": True, "confidence": 1.0 if mapped else 0.6})
        for method in item["methods"]:
            if _is_getter_or_setter(method, field_names) or method["name"] in ("equals", "hashCode", "toString", "main"): continue
            returned, many = _base_type(method["return"])
            mapped = "void" if returned == "void" else JAVA_TYPES.get(returned) or "string"
            methods.append({"name": method["name"], "return_type": mapped, "selected": True, "confidence": 1.0})
        if len(attributes) > MAX_MEMBERS or len(methods) > MAX_MEMBERS: warnings.append(f"{name} tiene demasiados miembros: se importan los primeros {MAX_MEMBERS}.")
        classes.append({"id": ids[name], "name": name, "attributes": attributes[:MAX_MEMBERS], "methods": methods[:MAX_MEMBERS], "selected": True, "confidence": 1.0})
        if item["parent"] in chosen: add_relation(name, item["parent"], "inheritance", None, None)
        if item["abstract"]: warnings.append(f"{name} es abstracta: el modelo no distingue clases abstractas, se importó como clase común.")
    if len(relations) > MAX_RELATIONS:
        warnings.append(f"Se encontraron {len(relations)} relaciones: se importan las primeras {MAX_RELATIONS}.")
        relations = relations[:MAX_RELATIONS]
    return {"project_name": project_name[:200] or "Proyecto importado", "classes": classes, "relations": relations, "warnings": warnings[:100]}


def reverse_engineer_upload(data, filename):
    name = re.sub(r"\.(zip|java)$", "", filename or "proyecto", flags=re.I)
    return reverse_engineer(java_sources(data, filename or "proyecto.zip"), name)
