// Requirements traceability (A3): requirement → classes → endpoints → test cases and results. Pure: no React, no DOM.
import { resultsFor, statusOf } from "../chat/testrun-model.js";

export const KIND_LABELS = { funcional: "Funcional", no_funcional: "No funcional" };
export const PRIORITY_LABELS = { alta: "Alta", media: "Media", baja: "Baja" };
export const STATUS_LABELS = { borrador: "Borrador", aprobado: "Aprobado", implementado: "Implementado" };
export const COVERAGE_LABELS = { verificado: "Verificado", falla: "Prueba fallida", sin_pruebas: "Sin pruebas", sin_diseno: "Sin diseño", no_aplica: "Sin enlaces" };
export const SEVERITY_LABELS = { error: "Crítica", warning: "Advertencia", info: "Sugerencia" };
const SEVERITY_ORDER = { error: 0, warning: 1, info: 2 };
export const CRUD_PER_CLASS = 5; // list, get, create, update, delete: generated for every class

const sameEndpoint = (endpoint) => (testCase) => testCase.endpoint?.class_name === endpoint.class_name && testCase.endpoint?.name === endpoint.name;
export const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

// Sort the way a backlog is read: functional first, then by number (RF-02 before RF-10).
export function sortRequirements(requirements) {
  const number = (item) => Number(String(item.code).split("-")[1]) || 0;
  return [...(requirements || [])].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "funcional" ? -1 : 1) || number(a) - number(b));
}

// One row per requirement. Links to classes or endpoints that no longer exist are ignored (they could have been deleted a second ago).
// Test cases come from the deployment (`tests.cases`) and results from its last run (`tests.latest`).
export function traceRequirement(requirement, classesById, endpointsById, tests) {
  const classes = (requirement.class_ids || []).map((id) => classesById.get(id)).filter(Boolean);
  const endpoints = (requirement.endpoint_ids || []).map((id) => endpointsById.get(id)).filter(Boolean);
  const cases = endpoints.flatMap((endpoint) => (tests?.cases || []).filter(sameEndpoint(endpoint)));
  const results = endpoints.flatMap((endpoint) => resultsFor(tests?.latest, endpoint));
  const testStatus = statusOf(results);
  const designed = classes.length > 0 || endpoints.length > 0;
  let coverage;
  if (!designed) coverage = requirement.kind === "no_funcional" ? "no_aplica" : "sin_diseno";
  else if (testStatus === "failed") coverage = "falla";
  else if (testStatus === "passed") coverage = "verificado";
  else coverage = "sin_pruebas";
  return {
    requirement, classes, endpoints, coverage, testStatus, cases: cases.length,
    crud: classes.length * CRUD_PER_CLASS,
    passed: results.filter((item) => item.outcome === "passed").length,
    failed: results.filter((item) => item.outcome === "failed").length,
    pendingEndpoints: endpoints.filter((endpoint) => endpoint.status !== "approved"),
  };
}

// Problems the team should look at, most serious first.
export function traceabilityAlerts(rows, classes, endpoints) {
  const alerts = [];
  const push = (severity, code, title, detail, ref = null) => alerts.push({ severity, code, title, detail, ref });
  for (const row of rows) {
    const { requirement: r } = row, name = `${r.code} · ${r.title}`;
    if (row.coverage === "sin_diseno") push(r.status === "implementado" ? "error" : "warning", "requirement_without_design", name,
      r.status === "implementado" ? "Está marcado como implementado, pero no tiene ninguna clase ni endpoint que lo respalde." : "No está enlazado a ninguna clase ni endpoint del diseño.", r.id);
    if (row.coverage === "falla") push("error", "requirement_failing", name, `${plural(row.failed, "prueba falló", "pruebas fallaron")} en la última ejecución sobre sus endpoints.`, r.id);
    if (row.endpoints.length && !row.cases) push("info", "requirement_without_tests", name, "Sus endpoints todavía no tienen casos de prueba: despliegue la API para generarlos.", r.id);
    else if (row.cases && !row.testStatus) push("info", "requirement_not_run", name, `Tiene ${plural(row.cases, "caso", "casos")} de prueba que aún no se ejecutaron.`, r.id);
    if (row.pendingEndpoints.length) push("warning", "requirement_pending_endpoint", name, `Depende de ${plural(row.pendingEndpoints.length, "endpoint pendiente", "endpoints pendientes")} de aprobación: ${row.pendingEndpoints.map((e) => `${e.class_name}.${e.name}`).join(", ")}.`, r.id);
    if (r.status === "implementado" && row.coverage === "sin_pruebas") push("info", "implemented_unverified", name, "Está marcado como implementado, pero ninguna prueba lo verifica todavía.", r.id);
  }
  const linkedClasses = new Set(rows.flatMap((row) => row.classes.map((item) => item.id)));
  for (const item of classes || []) if (!linkedClasses.has(item.id)) push("warning", "class_without_requirement", `Clase ${item.name || "sin nombre"}`, "Ningún requisito la justifica: enlácela a uno o revise si sobra en el diseño.", item.id);
  const linkedEndpoints = new Set(rows.flatMap((row) => row.endpoints.map((item) => item.id)));
  for (const item of endpoints || []) if (item.status === "approved" && !linkedEndpoints.has(item.id)) push("warning", "endpoint_without_requirement", `Endpoint ${item.class_name}.${item.name}`, "Está aprobado, pero ningún requisito lo pide.", item.id);
  return alerts.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}

const percent = (part, total) => (total ? Math.round((part / total) * 100) : 0);

// Everything the panel and the exports need, from the current state of the board.
export function traceability(requirements, diagram, endpoints, tests) {
  const classes = diagram?.classes || [], items = endpoints || [];
  const classesById = new Map(classes.map((item) => [item.id, item])), endpointsById = new Map(items.map((item) => [item.id, item]));
  const rows = sortRequirements(requirements).map((requirement) => traceRequirement(requirement, classesById, endpointsById, tests));
  const alerts = traceabilityAlerts(rows, classes, items);
  const functional = rows.filter((row) => row.requirement.kind === "funcional");
  const linkedClasses = new Set(rows.flatMap((row) => row.classes.map((item) => item.id)));
  const designed = functional.filter((row) => row.coverage !== "sin_diseno").length;
  const verified = rows.filter((row) => row.coverage === "verificado").length;
  return {
    rows, alerts, classes,
    summary: {
      total: rows.length, functional: functional.length, nonFunctional: rows.length - functional.length,
      designed, designedPercent: percent(designed, functional.length),
      verified, verifiedPercent: percent(verified, rows.length),
      failing: rows.filter((row) => row.coverage === "falla").length,
      classesCovered: classes.filter((item) => linkedClasses.has(item.id)).length, classesTotal: classes.length,
      classesPercent: percent(classes.filter((item) => linkedClasses.has(item.id)).length, classes.length),
      errors: alerts.filter((item) => item.severity === "error").length, warnings: alerts.filter((item) => item.severity === "warning").length,
    },
  };
}

const csvCell = (value) => { const text = String(value ?? ""); return /[";\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text; };

// Matrix as CSV with ";" (what Excel expects with a Spanish locale) and a BOM so accents open correctly. One column per class.
export function traceabilityCsv(trace) {
  const header = ["Código", "Tipo", "Título", "Prioridad", "Estado", ...trace.classes.map((item) => item.name), "Endpoints", "Operaciones CRUD", "Casos de prueba", "Resultado", "Cobertura"];
  const lines = [header, ...trace.rows.map((row) => {
    const linked = new Set(row.classes.map((item) => item.id)), r = row.requirement;
    return [r.code, KIND_LABELS[r.kind], r.title, PRIORITY_LABELS[r.priority], STATUS_LABELS[r.status], ...trace.classes.map((item) => (linked.has(item.id) ? "X" : "")),
      row.endpoints.map((e) => `${e.http_method} ${e.route || e.path}`).join(" | "), row.crud, row.cases,
      row.testStatus ? `${row.passed} pasaron, ${row.failed} fallaron` : "", COVERAGE_LABELS[row.coverage]];
  })];
  return "\uFEFF" + lines.map((line) => line.map(csvCell).join(";")).join("\r\n") + "\r\n";
}

const mdCell = (value) => String(value ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

export function traceabilityReport(title, trace, date = new Date()) {
  const s = trace.summary, out = [];
  out.push(`# Matriz de trazabilidad: ${title || "Diagrama"}`, "", `Generada el ${date.toLocaleDateString("es")} a partir de los requisitos, el diagrama de clases, los endpoints y la última ejecución de pruebas.`, "");
  out.push("## Resumen", "", "| Indicador | Valor |", "| --- | ---: |",
    `| Requisitos | ${s.total} (${plural(s.functional, "funcional", "funcionales")}, ${plural(s.nonFunctional, "no funcional", "no funcionales")}) |`,
    `| Requisitos funcionales con diseño | ${s.designed} de ${s.functional} (${s.designedPercent} %) |`,
    `| Requisitos verificados por pruebas | ${s.verified} de ${s.total} (${s.verifiedPercent} %) |`,
    `| Clases justificadas por un requisito | ${s.classesCovered} de ${s.classesTotal} (${s.classesPercent} %) |`,
    `| Alertas | ${plural(s.errors, "crítica", "críticas")}, ${plural(s.warnings, "advertencia", "advertencias")} |`, "");
  out.push("## Matriz requisito × clase", "");
  if (!trace.rows.length) out.push("No hay requisitos registrados.", "");
  else {
    out.push(`| Requisito | ${trace.classes.map((item) => mdCell(item.name)).join(" | ")} | Cobertura |`, `| --- | ${trace.classes.map(() => ":---:").join(" | ")} | --- |`);
    for (const row of trace.rows) { const linked = new Set(row.classes.map((item) => item.id)); out.push(`| ${row.requirement.code} | ${trace.classes.map((item) => (linked.has(item.id) ? "●" : "")).join(" | ")} | ${COVERAGE_LABELS[row.coverage]} |`); }
    out.push("");
  }
  out.push("## Detalle", "");
  for (const row of trace.rows) {
    const r = row.requirement;
    out.push(`### ${r.code} · ${mdCell(r.title)}`, "", `- Tipo: ${KIND_LABELS[r.kind]} · Prioridad: ${PRIORITY_LABELS[r.priority]} · Estado: ${STATUS_LABELS[r.status]}`);
    if (r.description) out.push(`- Descripción: ${mdCell(r.description)}`);
    if (r.acceptance) out.push(`- Criterios de aceptación: ${mdCell(r.acceptance)}`);
    out.push(`- Clases: ${row.classes.map((item) => item.name).join(", ") || "ninguna"}${row.crud ? ` (${row.crud} operaciones CRUD generadas)` : ""}`,
      `- Endpoints: ${row.endpoints.map((e) => `${e.http_method} ${e.route || e.path}${e.status === "approved" ? "" : " (pendiente)"}`).join(", ") || "ninguno"}`,
      `- Pruebas: ${row.testStatus ? `${row.passed} pasaron, ${row.failed} fallaron de ${row.cases} casos` : row.cases ? `${row.cases} casos sin ejecutar` : "sin casos"}`,
      `- Cobertura: **${COVERAGE_LABELS[row.coverage]}**`, "");
  }
  out.push("## Alertas", "");
  if (!trace.alerts.length) out.push("Sin alertas: todo requisito tiene diseño y toda clase está justificada.");
  for (const alert of trace.alerts) out.push(`- **${SEVERITY_LABELS[alert.severity]}** · ${mdCell(alert.title)}: ${alert.detail}`);
  return out.join("\n") + "\n";
}
