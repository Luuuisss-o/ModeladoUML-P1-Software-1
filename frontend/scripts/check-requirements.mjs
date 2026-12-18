import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sortRequirements, traceability, traceabilityCsv, traceabilityReport } from "../src/features/requirements/traceability.js";

const cls = (id, name) => ({ id, name, x: 0, y: 0, attributes: [], methods: [] });
const diagram = { title: "Tienda", classes: [cls("c1", "Cliente"), cls("c2", "Pedido"), cls("c3", "Auditoria")], relations: [] };
const ep = (id, class_name, name, status = "approved") => ({ id, class_name, name, status, http_method: "GET", path: "/x", route: `/api/${class_name.toLowerCase()}/x` });
const endpoints = [ep("e1", "Cliente", "findByEmail"), ep("e2", "Pedido", "total", "proposed"), ep("e3", "Pedido", "huerfano")];
let n = 0;
const req = (code, fields = {}) => ({ id: `r${++n}`, code, kind: code.startsWith("RNF") ? "no_funcional" : "funcional", title: `Requisito ${code}`, description: "", acceptance: "", priority: "media", status: "borrador", class_ids: [], endpoint_ids: [], ...fields });
const requirements = [
  req("RF-10", { class_ids: ["c1"], endpoint_ids: ["e1"], status: "implementado" }),   // tested, passes
  req("RNF-01"),                                                                        // NFR without links: not an error
  req("RF-02", { class_ids: ["c2"], endpoint_ids: ["e2"] }),                            // pending endpoint, no tests
  req("RF-03", { status: "implementado" }),                                             // implemented without design: critical
  req("RF-04", { class_ids: ["c1", "gone"], endpoint_ids: ["deleted"] }),               // links to deleted elements are ignored
];
const tests = {
  cases: [{ id: "a", endpoint: { class_name: "Cliente", name: "findByEmail" } }, { id: "b", endpoint: { class_name: "Cliente", name: "findByEmail" } }],
  latest: { results: [{ endpoint: { class_name: "Cliente", name: "findByEmail" }, outcome: "passed" }, { endpoint: { class_name: "Cliente", name: "findByEmail" }, outcome: "passed" }] },
};

// --- Ordering: functional first, by number (RF-02 before RF-10) ---
assert.deepEqual(sortRequirements(requirements).map((item) => item.code), ["RF-02", "RF-03", "RF-04", "RF-10", "RNF-01"]);

const trace = traceability(requirements, diagram, endpoints, tests);
const row = (code) => trace.rows.find((item) => item.requirement.code === code);

// --- Coverage per requirement ---
assert.equal(row("RF-10").coverage, "verificado"); assert.equal(row("RF-10").passed, 2); assert.equal(row("RF-10").cases, 2); assert.equal(row("RF-10").crud, 5);
assert.equal(row("RF-02").coverage, "sin_pruebas"); assert.deepEqual(row("RF-02").pendingEndpoints.map((e) => e.id), ["e2"]);
assert.equal(row("RF-03").coverage, "sin_diseno");
assert.equal(row("RNF-01").coverage, "no_aplica", "a non-functional requirement may have no class");
assert.deepEqual(row("RF-04").classes.map((c) => c.id), ["c1"]); assert.equal(row("RF-04").endpoints.length, 0);

// A failing case wins over passing ones.
const failing = traceability(requirements, diagram, endpoints, { ...tests, latest: { results: [...tests.latest.results, { endpoint: { class_name: "Cliente", name: "findByEmail" }, outcome: "failed" }] } });
assert.equal(failing.rows.find((item) => item.requirement.code === "RF-10").coverage, "falla");
assert.ok(failing.alerts.some((alert) => alert.code === "requirement_failing" && alert.severity === "error"));
// Without a deployment there are no test cases: designed requirements are "sin pruebas", never "verificado".
assert.equal(traceability(requirements, diagram, endpoints, null).rows.find((item) => item.requirement.code === "RF-10").coverage, "sin_pruebas");

// --- Alerts ---
const codes = trace.alerts.map((alert) => `${alert.severity}:${alert.code}:${alert.ref}`);
assert.ok(codes.includes("error:requirement_without_design:r4"), "implemented without design is critical");
assert.ok(codes.includes("warning:requirement_pending_endpoint:r3"));
assert.ok(codes.includes("info:requirement_without_tests:r3"));
assert.ok(codes.includes("warning:class_without_requirement:c3"), "Auditoria is not justified by any requirement");
assert.ok(!codes.some((code) => code.includes("class_without_requirement:c1") || code.includes("class_without_requirement:c2")));
assert.ok(codes.includes("warning:endpoint_without_requirement:e3"), "an approved endpoint nobody asked for");
assert.ok(!codes.some((code) => code.includes(":r2")), "the unlinked NFR raises no alert");
assert.equal(trace.alerts[0].severity, "error", "most serious first");
const draft = traceability([req("RF-20")], diagram, [], null);
assert.equal(draft.alerts.find((alert) => alert.code === "requirement_without_design").severity, "warning", "a draft without design is a warning, not critical");

// --- Summary ---
assert.deepEqual(
  { total: trace.summary.total, functional: trace.summary.functional, designed: trace.summary.designed, designedPercent: trace.summary.designedPercent, verified: trace.summary.verified, classesCovered: trace.summary.classesCovered, classesPercent: trace.summary.classesPercent },
  { total: 5, functional: 4, designed: 3, designedPercent: 75, verified: 1, classesCovered: 2, classesPercent: 67 });
const empty = traceability([], { classes: [] }, [], null);
assert.equal(empty.summary.designedPercent, 0); assert.equal(empty.alerts.length, 0);

// --- CSV: ";" separated, BOM, one column per class, quoting ---
const quoted = traceability([req("RF-01", { title: 'Buscar "clientes"; rápido', class_ids: ["c2"] })], diagram, endpoints, null);
const csv = traceabilityCsv(quoted);
assert.ok(csv.startsWith("\uFEFFCódigo;Tipo;Título;Prioridad;Estado;Cliente;Pedido;Auditoria;Endpoints;"));
assert.match(csv, /\r\nRF-01;Funcional;"Buscar ""clientes""; rápido";Media;Borrador;;X;;;5;0;;Sin pruebas\r\n$/);

// --- Markdown report ---
const report = traceabilityReport("Tienda", trace, new Date(2026, 11, 18));
assert.match(report, /^# Matriz de trazabilidad: Tienda\n/);
assert.match(report, /\| Requisito \| Cliente \| Pedido \| Auditoria \| Cobertura \|/);
assert.match(report, /\| RF-10 \| ● \|  \|  \| Verificado \|/);
assert.match(report, /\| Requisitos funcionales con diseño \| 3 de 4 \(75 %\) \|/);
assert.match(report, /\*\*Crítica\*\* · RF-03 · Requisito RF-03: Está marcado como implementado/);
assert.match(report, /- Pruebas: 2 pasaron, 0 fallaron de 2 casos/);
assert.match(traceabilityReport("X", empty), /No hay requisitos registrados\.[\s\S]*Sin alertas/);
assert.match(report, /\| Requisitos \| 5 \(4 funcionales, 1 no funcional\) \|/);
assert.match(report, /\| Alertas \| 1 crítica, \d+ advertencias \|/);
assert.doesNotMatch(report, /undefined|NaN/);

// --- Wiring and purity ---
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
assert.match(read("../src/pages/board-canvas.jsx"), /<RequirementsPanel diagram=\{diagram\} diagramId=\{id\} endpoints=\{endpoints\.items\} tests=\{testRuns\.data\} readOnly=\{readOnly\}/);
assert.match(read("../src/components/layout/TopBar.jsx"), /onRequirements && <button/);
assert.match(read("../src/features/requirements/useRequirements.js"), /event\.event === "requirements\.changed"/);
assert.match(read("../src/features/canvas/useCanvasCollaboration.js"), /String\(event\.event\)\.startsWith\("requirements\."\)/, "the board must forward requirements.* events to the panel");
assert.doesNotMatch(read("../src/features/requirements/traceability.js"), /from "react"|document\.|window\.|localStorage/, "traceability.js must stay pure");
console.log("Requirements checks passed.");
