// IFPUG function point count derived from the UML class model. Pure logic: no React or DOM.
// Counting rules (shown to the user in the panel, so the estimate can be audited):
// - Every class is one Internal Logical File (ILF). There are no External Interface Files: the model has no external systems.
// - DET (data element types) = id + own attributes + inherited attributes + one reference per non-inheritance relation.
// - RET (record element types) = 1 + direct subclasses + composition parts.
// - Each class gets the five operations the Spring generator creates: create, update and delete (EI), list and get (EQ).
// - Each UML method is an EI when it returns void, otherwise an EO. Approved AI endpoints are counted by their kind.
export const WEIGHTS = { ILF: [7, 10, 15], EIF: [5, 7, 10], EI: [3, 4, 6], EO: [4, 5, 7], EQ: [3, 4, 6] };
export const LEVELS = ["Baja", "Media", "Alta"];
export const TYPE_LABELS = { ILF: "Archivo lógico interno (ALI)", EI: "Entrada externa (EE)", EO: "Salida externa (SE)", EQ: "Consulta externa (CE)" };
const MATRIX = [[0, 0, 1], [0, 1, 2], [1, 2, 2]];
const list = (value) => (Array.isArray(value) ? value : []);
const band = (value, limits) => (value <= limits[0] ? 0 : value <= limits[1] ? 1 : 2);

export function ilfLevel(ret, det) { return MATRIX[band(ret, [1, 5])][band(det, [19, 50])]; }
export function eiLevel(ftr, det) { return MATRIX[band(ftr, [1, 2])][band(det, [4, 15])]; }
export function eoEqLevel(ftr, det) { return MATRIX[band(ftr, [1, 3])][band(det, [5, 19])]; }
const levelFor = (type, ftr, det) => (type === "EI" ? eiLevel(ftr, det) : eoEqLevel(ftr, det));

function classFacts(diagram) {
  const classes = list(diagram?.classes).filter((item) => item?.id), byId = new Map(classes.map((item) => [item.id, item]));
  const relations = list(diagram?.relations).filter((relation) => byId.has(relation?.source_id) && byId.has(relation?.target_id));
  const parents = new Map(classes.map((item) => [item.id, []]));
  for (const relation of relations) if (relation.type === "inheritance" && relation.source_id !== relation.target_id) parents.get(relation.source_id).push(relation.target_id);
  const inherited = (id, seen = new Set()) => {
    // Cycle-safe walk up the generalization hierarchy.
    let total = 0;
    for (const parent of parents.get(id) || []) if (!seen.has(parent)) { seen.add(parent); total += list(byId.get(parent).attributes).length + inherited(parent, seen); }
    return total;
  };
  return classes.map((item) => {
    const references = [], referenced = new Set();
    for (const relation of relations) {
      if (relation.type === "inheritance") continue;
      if (relation.source_id === item.id || relation.target_id === item.id) { references.push(relation.id); referenced.add(relation.source_id === item.id ? relation.target_id : relation.source_id); }
    }
    // An association class references both ends of its relation.
    for (const relation of relations) if (relation.association_class_id === item.id) { references.push(`${relation.id}:source`, `${relation.id}:target`); referenced.add(relation.source_id); referenced.add(relation.target_id); }
    referenced.delete(item.id);
    const own = list(item.attributes).length, inheritedCount = inherited(item.id);
    const subclasses = relations.filter((relation) => relation.type === "inheritance" && relation.target_id === item.id && relation.source_id !== item.id).length;
    const parts = relations.filter((relation) => relation.type === "composition" && relation.source_id === item.id && relation.target_id !== item.id).length;
    return { item, own, inherited: inheritedCount, references: references.length, det: 1 + own + inheritedCount + references.length, ret: 1 + subclasses + parts, ftr: 1 + referenced.size };
  });
}

function transaction(name, className, type, ftr, det, origin) {
  const level = levelFor(type, ftr, det);
  return { name, className, type, ftr, det, level, points: WEIGHTS[type][level], origin };
}

// Approved endpoints from the Desarrollo chat; pending proposals are not part of the scope yet.
function endpointTransaction(endpoint, facts) {
  const fact = facts.find((entry) => entry.item.name === endpoint.class_name);
  const ftr = fact?.ftr || 1, det = fact?.det || 2, params = list(endpoint.params).length;
  const name = `${endpoint.http_method || ""} ${endpoint.path || endpoint.name || ""}`.trim();
  switch (endpoint.kind) {
    case "find_by_field": return transaction(name, endpoint.class_name, "EQ", 1, det, "Endpoint IA");
    case "count": case "sum_field": return transaction(name, endpoint.class_name, "EO", 1, 2, "Endpoint IA");
    case "set_field": return transaction(name, endpoint.class_name, "EI", 1, 2, "Endpoint IA");
    default: return transaction(name, endpoint.class_name, String(endpoint.http_method).toUpperCase() === "GET" ? "EQ" : "EI", ftr, Math.max(2, params + 1), "Endpoint IA");
  }
}

export function functionPoints(diagram, endpoints = []) {
  const facts = classFacts(diagram);
  const files = facts.map((fact) => {
    const level = ilfLevel(fact.ret, fact.det);
    return { name: fact.item.name, classId: fact.item.id, type: "ILF", det: fact.det, ret: fact.ret, level, points: WEIGHTS.ILF[level], detail: { own: fact.own, inherited: fact.inherited, references: fact.references } };
  });
  const transactions = [];
  for (const fact of facts) {
    const name = fact.item.name;
    transactions.push(
      transaction(`Crear ${name}`, name, "EI", fact.ftr, fact.det + 1, "CRUD generado"),
      transaction(`Actualizar ${name}`, name, "EI", fact.ftr, fact.det + 1, "CRUD generado"),
      transaction(`Eliminar ${name}`, name, "EI", 1, 2, "CRUD generado"),
      transaction(`Listar ${name}`, name, "EQ", fact.ftr, fact.det, "CRUD generado"),
      transaction(`Obtener ${name}`, name, "EQ", fact.ftr, fact.det, "CRUD generado"),
    );
    for (const method of list(fact.item.methods)) {
      const returnsValue = String(method.type || "void").trim().toLowerCase() !== "void";
      transactions.push(transaction(`${name}.${method.name}()`, name, returnsValue ? "EO" : "EI", fact.ftr, fact.own + fact.inherited + 1 + (returnsValue ? 1 : 0), "Método UML"));
    }
  }
  for (const endpoint of list(endpoints)) if (endpoint?.status === "approved") transactions.push(endpointTransaction(endpoint, facts));
  const byType = { ILF: 0, EI: 0, EO: 0, EQ: 0 }, counts = { ILF: files.length, EI: 0, EO: 0, EQ: 0 };
  for (const file of files) byType.ILF += file.points;
  for (const entry of transactions) { byType[entry.type] += entry.points; counts[entry.type] += 1; }
  const ufp = Object.values(byType).reduce((sum, value) => sum + value, 0);
  return { files, transactions, byType, counts, ufp };
}
