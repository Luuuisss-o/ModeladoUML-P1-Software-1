// Reverse engineering review: what the Java project proposes and what the person keeps. Pure: no React, no DOM.

const list = (value) => (Array.isArray(value) ? value : []);

/** "Pedido → Cliente (composition 0..* → 1)" */
export function relationText(relation) {
  const mult = relation.source_multiplicity || relation.target_multiplicity ? ` ${relation.source_multiplicity || "—"} → ${relation.target_multiplicity || "—"}` : "";
  return `${relation.source} → ${relation.target} (${relation.type}${mult})${relation.label ? ` · ${relation.label}` : ""}`;
}

export const memberSummary = (item) => [
  ...list(item.attributes).map((a) => `${a.name}: ${a.type}`),
  ...list(item.methods).map((m) => `${m.name}(): ${m.return_type}`),
].join(", ");

/** The proposal with one class (un)selected; relations of unselected classes are not applied either. */
export function toggleClass(proposal, classId, selected) {
  const classes = list(proposal.classes).map((c) => (c.id === classId ? { ...c, selected } : c));
  const kept = new Set(classes.filter((c) => c.selected !== false).map((c) => c.id));
  return { ...proposal, classes, relations: list(proposal.relations).map((r) => ({ ...r, selected: kept.has(r.source_id) && kept.has(r.target_id) })) };
}

export function selectionCounts(proposal) {
  return {
    classes: list(proposal?.classes).filter((c) => c.selected !== false).length,
    relations: list(proposal?.relations).filter((r) => r.selected !== false).length,
  };
}

export const ACCEPTED_FILES = ".zip,.java";
export const isAcceptedFile = (name) => /\.(zip|java)$/i.test(String(name || ""));
