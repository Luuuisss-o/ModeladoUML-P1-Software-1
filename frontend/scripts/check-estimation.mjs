import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { eiLevel, eoEqLevel, functionPoints, ilfLevel, WEIGHTS } from "../src/features/estimation/function-points.js";
import { cocomoEstimate, DEFAULT_SETTINGS, normalizeSettings } from "../src/features/estimation/cocomo.js";
import { estimationReport } from "../src/features/estimation/estimation-report.js";

const close = (actual, expected, tolerance = 0.01, label = "") => assert.ok(Math.abs(actual - expected) <= tolerance, `${label} expected ${expected}, got ${actual}`);
const cls = (id, name, attributes = 0, methods = []) => ({ id, name, x: 0, y: 0, attributes: Array.from({ length: attributes }, (_, index) => ({ id: `${id}a${index}`, name: `a${index}`, type: "String" })), methods: methods.map(([name, type], index) => ({ id: `${id}m${index}`, name, type })) });
const rel = (id, source_id, target_id, type = "association", extra = {}) => ({ id, source_id, target_id, type, ...extra });

// --- IFPUG complexity tables (boundaries) ---
assert.equal(ilfLevel(1, 19), 0); assert.equal(ilfLevel(1, 20), 0); assert.equal(ilfLevel(1, 51), 1);
assert.equal(ilfLevel(2, 19), 0); assert.equal(ilfLevel(2, 20), 1); assert.equal(ilfLevel(5, 51), 2);
assert.equal(ilfLevel(6, 1), 1); assert.equal(ilfLevel(6, 20), 2);
assert.equal(eiLevel(1, 4), 0); assert.equal(eiLevel(1, 16), 1); assert.equal(eiLevel(2, 5), 1); assert.equal(eiLevel(2, 16), 2); assert.equal(eiLevel(3, 1), 1); assert.equal(eiLevel(3, 5), 2);
assert.equal(eoEqLevel(1, 5), 0); assert.equal(eoEqLevel(1, 20), 1); assert.equal(eoEqLevel(3, 6), 1); assert.equal(eoEqLevel(3, 20), 2); assert.equal(eoEqLevel(4, 1), 1); assert.equal(eoEqLevel(4, 6), 2);
assert.deepEqual(WEIGHTS.ILF, [7, 10, 15]); assert.deepEqual(WEIGHTS.EI, [3, 4, 6]); assert.deepEqual(WEIGHTS.EO, [4, 5, 7]); assert.deepEqual(WEIGHTS.EQ, [3, 4, 6]);

// --- One isolated class, counted by hand: ILF low 7 + 3 EI low (9) + 2 EQ low (6) = 22 ---
const single = functionPoints({ classes: [cls("c", "Cliente", 2)], relations: [] });
assert.equal(single.files[0].det, 3); assert.equal(single.files[0].ret, 1); assert.equal(single.files[0].points, 7);
assert.equal(single.transactions.length, 5);
assert.deepEqual(single.counts, { ILF: 1, EI: 3, EO: 0, EQ: 2 });
assert.equal(single.ufp, 22);
assert.deepEqual(functionPoints({ classes: [], relations: [] }).ufp, 0);

// --- Relations, inheritance, composition, methods, association class, endpoints ---
const model = {
  classes: [cls("p", "Persona", 3), cls("c", "Cliente", 1), cls("e", "Empleado", 2, [["calcularBono", "Double"], ["activar", "void"]]), cls("v", "Venta", 2), cls("d", "Detalle", 1), cls("i", "Inscripcion", 1)],
  relations: [rel("r1", "c", "p", "inheritance"), rel("r2", "e", "p", "inheritance"), rel("r3", "c", "v"), rel("r4", "d", "v", "composition"), rel("r5", "e", "v", "association", { association_class_id: "i" }), rel("ghost", "c", "missing")],
};
const counted = functionPoints(model, [
  { status: "approved", kind: "count", class_name: "Venta", http_method: "GET", path: "/ventas/contar" },
  { status: "approved", kind: "find_by_field", class_name: "Cliente", http_method: "GET", path: "/clientes/por-email" },
  { status: "approved", kind: "custom", class_name: "Venta", http_method: "POST", path: "/ventas/{id}/anular", params: [{ name: "id" }, { name: "motivo" }] },
  { status: "proposed", kind: "count", class_name: "Venta" },
]);
const file = (name) => counted.files.find((entry) => entry.name === name);
assert.equal(file("Persona").ret, 3, "two subclasses become record types");
assert.equal(file("Persona").det, 4);
assert.equal(file("Cliente").det, 1 + 1 + 3 + 1, "id + own + inherited + one reference");
assert.equal(file("Venta").ret, 2, "composition part is a record type");
assert.equal(file("Venta").det, 1 + 2 + 3, "references to Cliente, Detalle and Empleado");
assert.equal(file("Inscripcion").det, 1 + 1 + 2, "association class references both ends");
assert.ok(!counted.transactions.some((entry) => /missing|undefined/.test(entry.name)), "relations to missing classes are ignored");
const method = (name) => counted.transactions.find((entry) => entry.name === name);
assert.equal(method("Empleado.calcularBono()").type, "EO");
assert.equal(method("Empleado.activar()").type, "EI");
assert.equal(method("GET /ventas/contar").type, "EO");
assert.equal(method("GET /clientes/por-email").type, "EQ");
assert.equal(method("POST /ventas/{id}/anular").type, "EI");
assert.equal(method("POST /ventas/{id}/anular").det, 3);
assert.equal(counted.transactions.filter((entry) => entry.origin === "Endpoint IA").length, 3, "pending endpoints are not counted");
assert.equal(counted.transactions.filter((entry) => entry.origin === "CRUD generado").length, 30);
assert.equal(counted.ufp, Object.values(counted.byType).reduce((sum, value) => sum + value, 0));
assert.equal(counted.ufp, counted.files.reduce((sum, entry) => sum + entry.points, 0) + counted.transactions.reduce((sum, entry) => sum + entry.points, 0));
// Inheritance cycles do not hang.
assert.ok(functionPoints({ classes: [cls("a", "A", 1), cls("b", "B", 1)], relations: [rel("1", "a", "b", "inheritance"), rel("2", "b", "a", "inheritance")] }).ufp > 0);

// --- COCOMO II.2000, all nominal; reference values computed by hand ---
const nominal = cocomoEstimate(100, DEFAULT_SETTINGS);
close(nominal.ksloc, 5.3, 1e-9, "KSLOC");
close(nominal.scaleSum, 18.97, 1e-9, "scale sum");
close(nominal.exponent, 1.0997, 1e-9, "E");
close(nominal.effort, 18.40, 0.01, "PM");
close(nominal.duration, 9.26, 0.01, "TDEV");
close(nominal.staff, nominal.effort / nominal.duration, 1e-9, "staff");
close(nominal.hours, nominal.effort * 152, 1e-9, "hours");
close(nominal.cost, nominal.hours * 15, 1e-6, "cost");
assert.equal(nominal.belowCalibration, false);
assert.equal(cocomoEstimate(20, DEFAULT_SETTINGS).belowCalibration, true);
assert.equal(cocomoEstimate(0, DEFAULT_SETTINGS).effort, 0);
assert.equal(cocomoEstimate(0, DEFAULT_SETTINGS).duration, 0);
// Better tools and analysts lower the effort; a compressed schedule raises effort but not nominal duration.
const tuned = cocomoEstimate(100, { ...DEFAULT_SETTINGS, multipliers: { ...DEFAULT_SETTINGS.multipliers, TOOL: "VH", ACAP: "H" } });
close(tuned.effort, nominal.effort * 0.78 * 0.85, 1e-6, "multipliers");
const rushed = cocomoEstimate(100, { ...DEFAULT_SETTINGS, multipliers: { ...DEFAULT_SETTINGS.multipliers, SCED: "VL" } });
close(rushed.effort, nominal.effort * 1.43, 1e-6, "SCED effort");
close(rushed.duration, nominal.duration, 1e-9, "SCED duration");
const mature = cocomoEstimate(100, { ...DEFAULT_SETTINGS, scaleFactors: { PREC: "XH", FLEX: "XH", RESL: "XH", TEAM: "XH", PMAT: "XH" } });
close(mature.exponent, 0.91, 1e-9, "minimum exponent");
// Stored settings are sanitized.
const repaired = normalizeSettings({ slocPerFp: -3, hourlyRate: "x", currency: "  ", scaleFactors: { PREC: "ZZ", TEAM: "H" }, multipliers: { RELY: "XH" } });
assert.equal(repaired.slocPerFp, 53); assert.equal(repaired.hourlyRate, 15); assert.equal(repaired.currency, "USD");
assert.equal(repaired.scaleFactors.PREC, "N"); assert.equal(repaired.scaleFactors.TEAM, "H"); assert.equal(repaired.multipliers.RELY, "N", "RELY has no extra-high rating");
assert.equal(normalizeSettings({ hourlyRate: 0 }).hourlyRate, 0, "a zero rate is allowed");

// --- Report ---
const report = estimationReport("Tienda", counted, cocomoEstimate(counted.ufp, DEFAULT_SETTINGS));
assert.match(report, /^# Estimación de esfuerzo: Tienda\n/);
assert.match(report, new RegExp(`\\| Puntos de función sin ajustar \\| ${counted.ufp} \\|`));
assert.match(report, /\| Persona \| 4 \| 3 \| Baja \| 7 \|/);
assert.match(report, /\| Empleado\.calcularBono\(\) \| Método UML \| EO \|/);
assert.match(report, /## Reglas de conteo/);
assert.match(estimationReport("Mini", single, cocomoEstimate(single.ufp, DEFAULT_SETTINGS)), /menor a 2 KSLOC/);
assert.doesNotMatch(report, /undefined|NaN/);

// --- Wiring ---
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const board = read("../src/pages/board-canvas.jsx");
assert.match(board, /<EstimationPanel diagram=\{diagram\} endpoints=\{endpoints\.items\}/);
assert.match(read("../src/components/layout/TopBar.jsx"), /onEstimate && <button/);
for (const file of ["function-points.js", "cocomo.js", "estimation-report.js"]) assert.doesNotMatch(read(`../src/features/estimation/${file}`), /from "react"|document\.|window\.|localStorage/, `${file} must stay pure`);
console.log("Estimation checks passed.");
