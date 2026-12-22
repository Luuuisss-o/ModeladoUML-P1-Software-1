// PlantUML and Mermaid class-diagram text from the editor model. Pure logic: no React or DOM.
const list = (value) => (Array.isArray(value) ? value : []);
const clean = (value) => String(value ?? "").replace(/[\r\n]+/g, " ").trim();
const quoted = (value) => clean(value).replace(/"/g, "'");

// Unique, tool-safe identifiers per class id (names may repeat or contain spaces and accents).
export function classIdentifiers(classes) {
  const used = new Set(), ids = new Map();
  for (const item of list(classes)) {
    const base = clean(item?.name).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\W+/g, "_").replace(/^_+|_+$/g, "") || "Clase";
    let id = /^\d/.test(base) ? `C_${base}` : base, suffix = 2;
    while (used.has(id)) id = `${base}_${suffix++}`;
    used.add(id);
    ids.set(item.id, id);
  }
  return ids;
}

function resolvedRelations(diagram, ids) {
  return list(diagram?.relations).filter((relation) => ids.has(relation?.source_id) && ids.has(relation?.target_id));
}

// These relations go part (source) -> whole (target); the text puts the whole first so the diamond sits on it.
const WHOLE_FIRST = new Set(["composition", "aggregation"]);
const PLANTUML_ARROWS = { inheritance: "<|--", composition: "*--", aggregation: "o--", dependency: "..>", association: "--" };

export function toPlantUml(diagram) {
  const classes = list(diagram?.classes), ids = classIdentifiers(classes), lines = ["@startuml"];
  if (clean(diagram?.title)) lines.push(`title ${clean(diagram.title)}`);
  lines.push("skinparam classAttributeIconSize 0", "hide empty methods", "");
  for (const item of classes) {
    const id = ids.get(item.id), name = clean(item.name);
    lines.push(`class ${name === id ? id : `"${quoted(name)}" as ${id}`}${item.is_association ? " <<association>>" : ""} {`);
    for (const attribute of list(item.attributes)) lines.push(`  ${clean(attribute.name)} : ${clean(attribute.type) || "string"}`);
    for (const method of list(item.methods)) lines.push(`  ${clean(method.name)}() : ${clean(method.type) || "void"}`);
    lines.push("}");
  }
  const relations = resolvedRelations(diagram, ids);
  if (relations.length) lines.push("");
  for (const relation of relations) {
    const source = ids.get(relation.source_id), target = ids.get(relation.target_id), label = clean(relation.label);
    // Inheritance is written parent-first so the triangle sits on the parent.
    const [left, right, leftMultiplicity, rightMultiplicity] = relation.type === "inheritance"
      ? [target, source, "", ""]
      : WHOLE_FIRST.has(relation.type)
      ? [target, source, relation.target_multiplicity, relation.source_multiplicity]
      : [source, target, relation.source_multiplicity, relation.target_multiplicity];
    const ends = (value) => (clean(value) ? ` "${quoted(value)}"` : "");
    lines.push(`${left}${ends(leftMultiplicity)} ${PLANTUML_ARROWS[relation.type] || PLANTUML_ARROWS.association}${ends(rightMultiplicity)} ${right}${label ? ` : ${label}` : ""}`);
    if (ids.has(relation.association_class_id)) lines.push(`(${source}, ${target}) .. ${ids.get(relation.association_class_id)}`);
  }
  lines.push("@enduml");
  return `${lines.join("\n")}\n`;
}

const MERMAID_ARROWS = { inheritance: "<|--", composition: "*--", aggregation: "o--", dependency: "..>", association: "--" };

export function toMermaid(diagram) {
  const classes = list(diagram?.classes), ids = classIdentifiers(classes), lines = [];
  if (clean(diagram?.title)) lines.push("---", `title: ${quoted(diagram.title)}`, "---");
  lines.push("classDiagram");
  for (const item of classes) {
    const id = ids.get(item.id), name = clean(item.name);
    // The label and the member block go on separate statements: Mermaid does not accept both at once.
    const members = [
      ...(item.is_association ? ["<<association>>"] : []),
      ...list(item.attributes).map((attribute) => `${clean(attribute.name)} : ${clean(attribute.type) || "string"}`),
      ...list(item.methods).map((method) => `${clean(method.name)}() ${clean(method.type) || "void"}`),
    ];
    if (name !== id || !members.length) lines.push(`  class ${id}${name === id ? "" : `["${quoted(name)}"]`}`);
    if (members.length) lines.push(`  class ${id} {`, ...members.map((member) => `    ${member}`), "  }");
  }
  for (const relation of resolvedRelations(diagram, ids)) {
    const source = ids.get(relation.source_id), target = ids.get(relation.target_id), label = clean(relation.label).replace(/:/g, " ");
    const [left, right, leftMultiplicity, rightMultiplicity] = relation.type === "inheritance"
      ? [target, source, "", ""]
      : WHOLE_FIRST.has(relation.type)
      ? [target, source, relation.target_multiplicity, relation.source_multiplicity]
      : [source, target, relation.source_multiplicity, relation.target_multiplicity];
    const ends = (value) => (clean(value) ? ` "${quoted(value)}"` : "");
    lines.push(`  ${left}${ends(leftMultiplicity)} ${MERMAID_ARROWS[relation.type] || MERMAID_ARROWS.association}${ends(rightMultiplicity)} ${right}${label ? ` : ${label}` : ""}`);
    // Mermaid has no association-class notation; a note keeps the information visible.
    if (ids.has(relation.association_class_id)) lines.push(`  note for ${ids.get(relation.association_class_id)} "Clase de asociación entre ${quoted(classes.find((c) => c.id === relation.source_id)?.name)} y ${quoted(classes.find((c) => c.id === relation.target_id)?.name)}"`);
  }
  return `${lines.join("\n")}\n`;
}

// Safe download name such as "inventario-tienda.puml".
export function exportFileName(title, extension) {
  const base = clean(title).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `${base || "diagrama"}.${extension}`;
}
