// Design timeline: turn stored versions into drawable diagrams and colour what changed. Pure: no React, no DOM.
// The server says WHAT changed (summary text, from exporters/diagram_diff.py); this only marks it on the drawing.

const list = (value) => (Array.isArray(value) ? value : []);
const byId = (items) => new Map(list(items).map((item) => [item.id, item]));
const RELATION_FIELDS = ["source_id", "target_id", "type", "label", "source_multiplicity", "target_multiplicity", "association_class_id"];

/** A version snapshot in the shape the SVG renderer expects (methods carry `type`, as in the editor). */
export function toEditorShape(snapshot) {
  return {
    title: snapshot?.title || "",
    classes: list(snapshot?.classes).map((item) => ({ ...item, methods: list(item.methods).map((m) => ({ ...m, type: m.type || m.return_type || "void" })) })),
    relations: list(snapshot?.relations),
  };
}

const sameMembers = (a, b, field) => JSON.stringify(list(a).map((m) => [m.id, m.name, m[field]])) === JSON.stringify(list(b).map((m) => [m.id, m.name, m[field]]));
const classChanged = (a, b) => a.name !== b.name || Boolean(a.is_association) !== Boolean(b.is_association) || !sameMembers(a.attributes, b.attributes, "type") || !sameMembers(a.methods, b.methods, "return_type");
const relationChanged = (a, b) => RELATION_FIELDS.some((field) => (a[field] ?? null) !== (b[field] ?? null));

/** Marks for drawing `after`: what was added or changed since `before` (moves are not design changes). */
export function changeMarks(before, after) {
  const marks = { classes: {}, relations: {} };
  if (!before) return marks;
  const oldClasses = byId(before.classes), oldRelations = byId(before.relations);
  for (const item of list(after?.classes)) {
    const previous = oldClasses.get(item.id);
    if (!previous) marks.classes[item.id] = "added";
    else if (classChanged(previous, item)) marks.classes[item.id] = "changed";
  }
  for (const item of list(after?.relations)) {
    const previous = oldRelations.get(item.id);
    if (!previous) marks.relations[item.id] = "added";
    else if (relationChanged(previous, item)) marks.relations[item.id] = "changed";
  }
  return marks;
}

/** One drawing for a comparison: the newer diagram plus, in red, what it no longer has. */
export function comparisonView(before, after) {
  const marks = changeMarks(before, after);
  const keptClasses = new Set(list(after?.classes).map((c) => c.id)), keptRelations = new Set(list(after?.relations).map((r) => r.id));
  const removedClasses = list(before?.classes).filter((c) => !keptClasses.has(c.id));
  const removedRelations = list(before?.relations).filter((r) => !keptRelations.has(r.id));
  removedClasses.forEach((c) => { marks.classes[c.id] = "removed"; });
  removedRelations.forEach((r) => { marks.relations[r.id] = "removed"; });
  return { diagram: toEditorShape({ title: after?.title, classes: [...list(after?.classes), ...removedClasses], relations: [...list(after?.relations), ...removedRelations] }), marks };
}

export function countMarks(marks) {
  const values = [...Object.values(marks?.classes || {}), ...Object.values(marks?.relations || {})];
  return { added: values.filter((v) => v === "added").length, changed: values.filter((v) => v === "changed").length, removed: values.filter((v) => v === "removed").length };
}

export const formatWhen = (iso) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("es", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
};

/** "Versión 12 · 19/12 14:35 · Ana, IA" */
export function versionLabel(version) {
  if (!version) return "";
  const who = list(version.authors).join(", ");
  return [`Versión ${version.number}`, formatWhen(version.created_at), who].filter(Boolean).join(" · ");
}

/** Next frame of the replay, or null at the end (playback stops there). */
export const nextFrame = (index, length) => (index + 1 < length ? index + 1 : null);

/** The drawing as an <img> source, so the SVG is shown without injecting markup into the page. */
export const svgDataUrl = (svg) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
