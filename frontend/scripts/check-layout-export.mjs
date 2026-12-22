import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { autoLayout, classSize, hierarchyEdge, layoutChanges, LAYOUT_OPTIONS } from "../src/features/layout/auto-layout.js";
import { classIdentifiers, exportFileName, toMermaid, toPlantUml } from "../src/features/export/diagram-text.js";
import { diagramToSvg, escapeXml, exportBoxes } from "../src/features/export/diagram-svg.js";

const cls = (id, name, x = 0, y = 0, extra = {}) => ({ id, name, x, y, attributes: [], methods: [], ...extra });
const rel = (id, source_id, target_id, type = "association", extra = {}) => ({ id, source_id, target_id, type, ...extra });
const overlaps = (a, b, sizeA, sizeB) => a.x < b.x + sizeB.width && b.x < a.x + sizeA.width && a.y < b.y + sizeB.height && b.y < a.y + sizeA.height;

// --- Auto-layout ---
assert.deepEqual(hierarchyEdge(rel("r", "child", "parent", "inheritance")), ["parent", "child"]);
assert.deepEqual(hierarchyEdge(rel("r", "part", "whole", "composition")), ["whole", "part"]);
assert.equal(hierarchyEdge(rel("r", "a", "a")), null);
assert.deepEqual(autoLayout({ classes: [], relations: [] }), {});

const shop = {
  classes: [
    cls("persona", "Persona", 900, 900), cls("cliente", "Cliente", 10, 10), cls("empleado", "Empleado", 500, 20),
    cls("venta", "Venta", 300, 600, { attributes: [{ id: "a1", name: "fecha", type: "Date" }] }), cls("detalle", "DetalleVenta", 50, 400),
    cls("producto", "Producto", 700, 300), cls("auditoria", "Auditoria", 1200, 50), cls("config", "Config", 1300, 50),
  ],
  relations: [
    rel("r1", "cliente", "persona", "inheritance"), rel("r2", "empleado", "persona", "inheritance"),
    rel("r3", "cliente", "venta", "association", { source_multiplicity: "1", target_multiplicity: "0..*" }),
    rel("r4", "detalle", "venta", "composition", { source_multiplicity: "1..*", target_multiplicity: "1" }), rel("r5", "detalle", "producto"),
  ],
};
const positions = autoLayout(shop);
assert.equal(Object.keys(positions).length, shop.classes.length, "every class gets a position");
for (const point of Object.values(positions)) { assert.ok(Number.isInteger(point.x) && Number.isInteger(point.y)); assert.ok(point.x >= LAYOUT_OPTIONS.origin && point.y >= LAYOUT_OPTIONS.origin); }
assert.ok(positions.persona.y < positions.cliente.y && positions.persona.y < positions.empleado.y, "parent above its children");
assert.equal(positions.cliente.y, positions.empleado.y, "siblings share a level");
assert.ok(positions.cliente.y < positions.venta.y && positions.venta.y < positions.detalle.y && positions.detalle.y < positions.producto.y, "wholes above parts, sources above targets");
const sizes = Object.fromEntries(shop.classes.map((item) => [item.id, classSize(item)]));
const ids = Object.keys(positions);
for (let i = 0; i < ids.length; i += 1) for (let j = i + 1; j < ids.length; j += 1) assert.ok(!overlaps(positions[ids[i]], positions[ids[j]], sizes[ids[i]], sizes[ids[j]]), `${ids[i]} overlaps ${ids[j]}`);
const connectedRight = Math.max(...["persona", "cliente", "empleado", "venta", "detalle", "producto"].map((id) => positions[id].x + sizes[id].width));
assert.ok(positions.auditoria.x > connectedRight && positions.config.x > connectedRight, "isolated classes go after the connected group");
assert.deepEqual(autoLayout(shop), positions, "layout is deterministic");
// Measured sizes are respected.
const wide = autoLayout(shop, { cliente: { width: 600, height: 300 } });
assert.ok(wide.empleado.x >= wide.cliente.x + 600 || wide.cliente.x >= wide.empleado.x + sizes.empleado.width);
// Cycles do not hang and still produce a position per class.
const cyclic = { classes: [cls("a", "A"), cls("b", "B"), cls("c", "C")], relations: [rel("1", "a", "b"), rel("2", "b", "c"), rel("3", "c", "a"), rel("4", "a", "a")] };
assert.equal(Object.keys(autoLayout(cyclic)).length, 3);
// A generalization wins over an association cycle.
const mixed = autoLayout({ classes: [cls("p", "Padre"), cls("h", "Hijo")], relations: [rel("1", "p", "h"), rel("2", "h", "p", "inheritance")] });
assert.ok(mixed.p.y < mixed.h.y);
// Association class hangs below both ends.
const assoc = autoLayout({ classes: [cls("e", "Estudiante"), cls("m", "Materia"), cls("i", "Inscripcion", 0, 0, { is_association: true })], relations: [rel("1", "e", "m", "association", { association_class_id: "i" })] });
assert.ok(assoc.i.y > assoc.e.y && assoc.i.y > assoc.m.y);
// Wide diagrams wrap into rows.
const many = { classes: Array.from({ length: 30 }, (_, index) => cls(`k${index}`, `K${index}`)), relations: Array.from({ length: 15 }, (_, index) => rel(`r${index}`, `k${index * 2}`, `k${index * 2 + 1}`)) };
const wrapped = autoLayout(many);
assert.ok(Math.max(...Object.values(wrapped).map((point) => point.x)) < LAYOUT_OPTIONS.maxRowWidth + LAYOUT_OPTIONS.origin);
// Only real moves are reported, with the previous position for undo.
const already = { classes: [cls("a", "A", positions.cliente.x, positions.cliente.y)], relations: [] };
assert.deepEqual(layoutChanges(already, { a: { x: positions.cliente.x, y: positions.cliente.y } }), []);
assert.deepEqual(layoutChanges(shop, positions).find((change) => change.id === "cliente").previous, { x: 10, y: 10 });

// --- PlantUML / Mermaid ---
const named = { title: "Tienda Ñandú", classes: [cls("1", "Cliente"), cls("2", "Línea de venta"), cls("3", "Cliente"), cls("4", "2024Reporte")], relations: [] };
assert.deepEqual([...classIdentifiers(named.classes).values()], ["Cliente", "Linea_de_venta", "Cliente_2", "C_2024Reporte"]);
assert.equal(exportFileName("Tienda Ñandú / Q3", "puml"), "tienda-nandu-q3.puml");
assert.equal(exportFileName("", "png"), "diagrama.png");

const plant = toPlantUml(shop);
assert.match(plant, /^@startuml\n/);
assert.match(plant, /@enduml\n$/);
assert.match(plant, /class Venta \{\n  fecha : Date\n\}/);
assert.match(plant, /Persona <\|-- Cliente/);
assert.match(plant, /Cliente "1" -- "0\.\.\*" Venta/);
assert.match(plant, /Venta "1" \*-- "1\.\.\*" DetalleVenta/, "the diamond sits on the whole (target)");
assert.match(toPlantUml(named), /class "Línea de venta" as Linea_de_venta \{/);
const assocDiagram = { classes: [cls("e", "Estudiante"), cls("m", "Materia"), cls("i", "Inscripcion", 0, 0, { is_association: true, methods: [{ id: "m1", name: "aprobar", type: "boolean" }] })], relations: [rel("1", "e", "m", "aggregation", { label: "cursa" }), rel("2", "e", "m", "dependency", { association_class_id: "i" })] };
const plantAssoc = toPlantUml(assocDiagram);
assert.match(plantAssoc, /class Inscripcion <<association>> \{\n  aprobar\(\) : boolean\n\}/);
assert.match(plantAssoc, /Materia o-- Estudiante : cursa/);
assert.match(plantAssoc, /Estudiante \.\.> Materia\n\(Estudiante, Materia\) \.\. Inscripcion/);

const mermaid = toMermaid(shop);
assert.match(mermaid, /^classDiagram\n/);
assert.match(mermaid, /  class Venta \{\n    fecha : Date\n  \}/);
assert.match(mermaid, /  Venta "1" \*-- "1\.\.\*" DetalleVenta/);
assert.match(mermaid, /  Persona <\|-- Empleado/);
assert.match(mermaid, /  Cliente "1" -- "0\.\.\*" Venta/);
assert.doesNotMatch(mermaid, /class Persona \{/, "classes without members have no empty block");
assert.match(toMermaid(named), /^---\ntitle: Tienda Ñandú\n---\nclassDiagram\n/);
assert.match(toMermaid(named), /  class Linea_de_venta\["Línea de venta"\]\n/);
assert.match(toMermaid(assocDiagram), /note for Inscripcion "Clase de asociación entre Estudiante y Materia"/);
assert.match(toMermaid(assocDiagram), /<<association>>/);
// Relations to missing classes are skipped, not exported broken.
assert.doesNotMatch(toMermaid({ classes: [cls("a", "A")], relations: [rel("x", "a", "ghost")] }), /ghost|undefined/);
assert.doesNotMatch(toPlantUml({ classes: [cls("a", "A")], relations: [rel("x", "a", "ghost")] }), /ghost|undefined/);

// --- SVG ---
assert.equal(escapeXml(`<a href="x">&</a>`), "&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;");
const { svg, width, height } = diagramToSvg({ ...shop, title: "Ventas <demo>" });
assert.match(svg, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
assert.match(svg, new RegExp(`width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"`));
assert.match(svg, /<title>Ventas &lt;demo&gt;<\/title>/);
assert.equal((svg.match(/class="name"/g) || []).length, shop.classes.length);
assert.match(svg, /marker-end="url\(#inheritance\)"/);
assert.match(svg, /marker-end="url\(#composition\)"/);
assert.match(svg, />0\.\.\*<\/text>/);
assert.match(svg, /fecha : Date/);
assert.doesNotMatch(svg, /NaN|undefined|foreignObject|<script|href=/);
assert.match(diagramToSvg(assocDiagram).svg, /«association»/);
assert.match(diagramToSvg(assocDiagram).svg, /stroke-dasharray="5 4"/);
assert.match(diagramToSvg({ classes: [], relations: [] }).svg, /Diagrama vacío/);
const boxes = exportBoxes({ classes: [cls("w", "X".repeat(80))] }, { w: { width: 120 } });
assert.ok(boxes.get("w").width > 500, "long names widen the box");
assert.equal(exportBoxes({ classes: [cls("w", "A")] }, { w: { width: 400 } }).get("w").width, 400, "measured width is kept");

// --- Wiring ---
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const board = read("../src/pages/board-canvas.jsx"), topBar = read("../src/components/layout/TopBar.jsx");
assert.match(board, /useAutoLayout\(\{ diagram, classDimensions, mutate, setError \}\)/);
assert.match(board, /onAutoLayout=\{readOnly \|\| !diagram\.classes\.length \? null : layout\.apply\}/, "viewers cannot reorder");
assert.match(board, /onUndo=\{readOnly \? null : layout\.undo\}/);
assert.match(topBar, /Abrir menú Exportar diagrama/);
assert.match(topBar, /diagramExport\.formats\.map/);
for (const file of ["../src/features/layout/auto-layout.js", "../src/features/export/diagram-text.js", "../src/features/export/diagram-svg.js"]) assert.doesNotMatch(read(file), /from "react"|document\.|window\./, `${file} must stay pure`);
console.log("Layout and export checks passed.");
