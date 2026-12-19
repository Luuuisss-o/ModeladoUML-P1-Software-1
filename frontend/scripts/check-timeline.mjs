import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { changeMarks, comparisonView, countMarks, nextFrame, svgDataUrl, toEditorShape, versionLabel } from "../src/features/timeline/timeline-model.js";
import { diagramToSvg } from "../src/features/export/diagram-svg.js";

const before = { title: "T", classes: [
  { id: "a", name: "Cliente", x: 0, y: 0, attributes: [{ id: "a1", name: "nombre", type: "string" }], methods: [] },
  { id: "b", name: "Venta", x: 300, y: 0, attributes: [], methods: [{ id: "m", name: "pagar", return_type: "void" }] },
  { id: "c", name: "Viejo", x: 0, y: 300, attributes: [], methods: [] }],
  relations: [{ id: "r1", source_id: "a", target_id: "b", type: "association", source_multiplicity: "1", target_multiplicity: "0..*" }] };
const after = structuredClone(before);
after.classes = after.classes.filter((c) => c.id !== "c");
after.classes[0].attributes.push({ id: "a2", name: "email", type: "string" });
after.classes[1].x = 999; // a move is not a design change
after.classes.push({ id: "d", name: "Pago", x: 0, y: 0, attributes: [], methods: [] });
after.relations[0].target_multiplicity = "1..*";
after.relations.push({ id: "r2", source_id: "d", target_id: "b", type: "composition" });

// --- marks: added, changed, removed; moves ignored ---
assert.deepEqual(changeMarks(before, after), { classes: { a: "changed", d: "added" }, relations: { r1: "changed", r2: "added" } });
assert.deepEqual(changeMarks(null, after), { classes: {}, relations: {} }, "the first version marks nothing");
const view = comparisonView(before, after);
assert.equal(view.marks.classes.c, "removed");
assert.ok(view.diagram.classes.some((c) => c.id === "c"), "removed classes are drawn (in red) so the comparison shows them");
assert.deepEqual(countMarks(view.marks), { added: 2, changed: 2, removed: 1 });

// --- shapes and drawing ---
assert.equal(toEditorShape(before).classes[1].methods[0].type, "void", "snapshots carry return_type; the renderer reads type");
const { svg } = diagramToSvg(view.diagram, {}, view.marks);
assert.match(svg, /stroke="#1a7f37"/); assert.match(svg, /stroke="#c62828"/); assert.match(svg, /stroke="#b7791f"/);
assert.match(svg, />eliminado</); assert.match(svg, />agregado</);
assert.doesNotMatch(diagramToSvg(after).svg, /#1a7f37|eliminado/, "without marks the export is unchanged");
assert.ok(svgDataUrl("<svg/>").startsWith("data:image/svg+xml;charset=utf-8,%3Csvg"));

// --- replay ---
assert.equal(nextFrame(0, 3), 1); assert.equal(nextFrame(2, 3), null);
assert.match(versionLabel({ number: 12, created_at: "2026-12-19T18:35:00Z", authors: ["Ana", "IA"] }), /^Versión 12 · .+ · Ana, IA$/);

// --- wiring ---
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
assert.match(read("../src/pages/board-canvas.jsx"), /<TimelinePanel diagramId=\{id\} readOnly=\{readOnly\}/);
assert.match(read("../src/components/layout/TopBar.jsx"), /onTimeline && <button/);
const hook = read("../src/features/timeline/useTimeline.js");
assert.match(hook, /versions\?snapshots=true/); assert.match(hook, /versions\/compare\?a=/); assert.match(hook, /\/restore`/);
const panel = read("../src/features/timeline/TimelinePanel.jsx");
assert.doesNotMatch(panel, /dangerouslySetInnerHTML/, "the SVG is shown as an image, never injected");
assert.match(panel, /window\.confirm/, "restoring asks first");
assert.doesNotMatch(read("../src/features/timeline/timeline-model.js"), /from "react"|document\.|window\./, "timeline-model.js must stay pure");
console.log("Timeline checks passed.");
