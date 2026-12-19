// Design branches: what the merge screen shows. Pure: no React, no DOM.
import { comparisonView } from "../timeline/timeline-model.js";

const SIDE_LABELS = { main: "Principal", branch: "Rama" };
export { SIDE_LABELS };

/** A conflict value as text for the person deciding ("long", "(eliminada)", a class name…). */
export function conflictValue(value) {
  if (value === null || value === undefined) return "(eliminado)";
  if (typeof value === "object") return value.name ? `${value.name}${Array.isArray(value.attributes) ? ` (${value.attributes.length} atributo(s))` : ""}` : "(elemento)";
  return String(value);
}

/** Every conflict needs a choice before merging. */
export const allChosen = (conflicts, choices) => (conflicts || []).every((c) => choices?.[c.id] === "main" || choices?.[c.id] === "branch");

/** The main diagram now, coloured with what the merge would add, change or remove. */
export const mergeView = (preview) => comparisonView(preview?.main_now, preview?.merged);

/** "pagos · 3 cambio(s) · 1 conflicto(s) · fusionada 2 vez/veces" */
export function branchLine(branch) {
  const parts = [`${branch.changes} cambio(s)`];
  if (branch.conflicts) parts.push(`${branch.conflicts} conflicto(s)`);
  if (branch.merges) parts.push(`fusionada ${branch.merges} ${branch.merges === 1 ? "vez" : "veces"}`);
  return parts.join(" · ");
}

export const boardHash = (diagramId) => `#/board/${diagramId}`;
