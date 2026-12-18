import { useEffect, useMemo, useState } from "react";
import { COVERAGE_LABELS, KIND_LABELS, plural, PRIORITY_LABELS, SEVERITY_LABELS, STATUS_LABELS, traceability, traceabilityCsv, traceabilityReport } from "./traceability.js";
import { useRequirements } from "./useRequirements.js";
import { exportFileName } from "../export/diagram-text.js";
import { downloadBlob, textBlob } from "../export/download.js";

const EMPTY = { kind: "funcional", title: "", description: "", acceptance: "", priority: "media", status: "borrador", class_ids: [], endpoint_ids: [] };
const options = (labels) => Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>);
const toggle = (list, id) => (list.includes(id) ? list.filter((item) => item !== id) : [...list, id]);

function CoverageChip({ coverage }) {
  return <span className={`requirements-chip ${coverage}`}>{COVERAGE_LABELS[coverage]}</span>;
}

function RequirementForm({ initial, classes, endpoints, busy, onSave, onCancel, onDelete }) {
  const [form, setForm] = useState(initial);
  const set = (patch) => setForm((current) => ({ ...current, ...patch }));
  const submit = (event) => { event.preventDefault(); if (form.title.trim()) onSave(form); };
  return <form className="requirements-form" onSubmit={submit}>
    <div className="estimation-grid">
      <label className="estimation-field"><span>Tipo</span><select value={form.kind} onChange={(event) => set({ kind: event.target.value })}>{options(KIND_LABELS)}</select></label>
      <label className="estimation-field"><span>Prioridad</span><select value={form.priority} onChange={(event) => set({ priority: event.target.value })}>{options(PRIORITY_LABELS)}</select></label>
      <label className="estimation-field"><span>Estado</span><select value={form.status} onChange={(event) => set({ status: event.target.value })}>{options(STATUS_LABELS)}</select></label>
    </div>
    <label className="estimation-field"><span>Título (historia de usuario o requisito)</span><input required maxLength={160} value={form.title} placeholder="Como cliente quiero registrar mis pedidos para…" onChange={(event) => set({ title: event.target.value })} autoFocus /></label>
    <label className="estimation-field"><span>Descripción</span><textarea rows={2} maxLength={2000} value={form.description} onChange={(event) => set({ description: event.target.value })} /></label>
    <label className="estimation-field"><span>Criterios de aceptación</span><textarea rows={2} maxLength={2000} value={form.acceptance} placeholder="Dado… cuando… entonces…" onChange={(event) => set({ acceptance: event.target.value })} /></label>
    <fieldset className="requirements-links"><legend>Clases que lo implementan</legend>
      {classes.length ? classes.map((item) => <label key={item.id}><input type="checkbox" checked={form.class_ids.includes(item.id)} onChange={() => set({ class_ids: toggle(form.class_ids, item.id) })} />{item.name || "Sin nombre"}</label>) : <p className="muted">El diagrama no tiene clases.</p>}
    </fieldset>
    <fieldset className="requirements-links"><legend>Endpoints de la IA</legend>
      {endpoints.length ? endpoints.map((item) => <label key={item.id}><input type="checkbox" checked={form.endpoint_ids.includes(item.id)} onChange={() => set({ endpoint_ids: toggle(form.endpoint_ids, item.id) })} /><code>{item.http_method}</code> {item.class_name}.{item.name}{item.status === "approved" ? "" : " (pendiente)"}</label>) : <p className="muted">Todavía no hay endpoints diseñados en el chat de Desarrollo.</p>}
    </fieldset>
    <div className="requirements-actions">
      {onDelete && <button type="button" className="ghost danger-text" disabled={busy} onClick={onDelete}>Eliminar</button>}
      <span />
      <button type="button" className="ghost" onClick={onCancel}>Cancelar</button>
      <button type="submit" disabled={busy || !form.title.trim()}>{busy ? "Guardando…" : "Guardar"}</button>
    </div>
  </form>;
}

export function RequirementsPanel({ diagram, diagramId, endpoints = [], tests = null, readOnly, subscribe, onClose }) {
  const requirements = useRequirements({ diagramId, subscribe });
  const [tab, setTab] = useState("lista"), [editing, setEditing] = useState(null);
  const trace = useMemo(() => traceability(requirements.items, diagram, endpoints, tests), [requirements.items, diagram, endpoints, tests]);
  const s = trace.summary, canEdit = !readOnly;
  useEffect(() => { const close = (event) => { if (event.key === "Escape" && !editing) onClose(); }; addEventListener("keydown", close); return () => removeEventListener("keydown", close); }, [onClose, editing]);

  const save = async (form) => {
    const body = { kind: form.kind, title: form.title, description: form.description, acceptance: form.acceptance, priority: form.priority, status: form.status, class_ids: form.class_ids, endpoint_ids: form.endpoint_ids };
    if (await (editing === "new" ? requirements.create(body) : requirements.update(editing.id, body))) setEditing(null);
  };
  const remove = async () => { if (window.confirm(`¿Eliminar el requisito ${editing.code}? Su código no se volverá a usar.`) && await requirements.remove(editing.id)) setEditing(null); };
  const toggleCell = (row, classId) => requirements.update(row.requirement.id, { class_ids: toggle(row.classes.map((item) => item.id), classId) });
  const name = (ext) => exportFileName(`trazabilidad ${diagram.title || ""}`, ext);
  const kpis = [
    ["Requisitos", String(s.total), `${plural(s.functional, "funcional", "funcionales")} · ${plural(s.nonFunctional, "no funcional", "no funcionales")}`],
    ["Con diseño", `${s.designedPercent} %`, `${s.designed} de ${s.functional} funcionales`],
    ["Verificados", `${s.verifiedPercent} %`, `${s.verified} con pruebas que pasan`],
    ["Clases justificadas", `${s.classesPercent} %`, `${s.classesCovered} de ${s.classesTotal}`],
    ["Alertas", String(trace.alerts.length), `${plural(s.errors, "crítica", "críticas")} · ${plural(s.warnings, "advertencia", "advertencias")}`],
  ];
  const current = editing === "new" ? EMPTY : editing && { ...EMPTY, ...editing, class_ids: trace.rows.find((row) => row.requirement.id === editing.id)?.classes.map((item) => item.id) ?? [], endpoint_ids: trace.rows.find((row) => row.requirement.id === editing.id)?.endpoints.map((item) => item.id) ?? [] };

  return <div className="modal-backdrop estimation-backdrop" onMouseDown={(event) => event.target === event.currentTarget && !editing && onClose()}><section className="estimation-modal requirements-modal" role="dialog" aria-modal="true" aria-labelledby="requirements-title">
    <div className="modal-heading"><div><p className="eyebrow">REQUISITOS · TRAZABILIDAD</p><h2 id="requirements-title">Requisitos del sistema</h2></div><button type="button" className="ghost" onClick={onClose} aria-label="Cerrar">×</button></div>
    <p className="muted">Cada requisito se enlaza a las clases y endpoints que lo implementan; las pruebas de la API desplegada indican si está verificado.</p>
    <div className="estimation-kpis">{kpis.map(([label, value, hint]) => <article key={label} className="estimation-kpi"><small>{label}</small><strong>{value}</strong><span>{hint}</span></article>)}</div>
    {requirements.error && <p className="notice estimation-warning" role="alert">{requirements.error} <button type="button" className="ghost" onClick={requirements.dismissError}>Ocultar</button></p>}

    {editing ? <><h3>{editing === "new" ? "Nuevo requisito" : `Editar ${editing.code}`}</h3><RequirementForm key={editing === "new" ? "new" : editing.id} initial={current} classes={trace.classes} endpoints={endpoints} busy={requirements.busy} onSave={save} onCancel={() => setEditing(null)} onDelete={editing === "new" ? null : remove} /></> : <>
      <div className="requirements-tabs" role="tablist">{[["lista", "Requisitos"], ["matriz", "Matriz"], ["alertas", `Alertas (${trace.alerts.length})`]].map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? "active" : "ghost"} onClick={() => setTab(id)}>{label}</button>)}</div>

      {tab === "lista" && <>
        {canEdit && <button type="button" className="requirements-new" onClick={() => setEditing("new")}>+ Nuevo requisito</button>}
        {!requirements.loaded ? <p className="muted">Cargando…</p> : !trace.rows.length ? <p className="notice" role="status">Todavía no hay requisitos. {canEdit ? "Agregue historias de usuario o requisitos y enlácelos a las clases que los implementan." : ""}</p> :
          <table className="estimation-table requirements-table"><thead><tr><th>Código</th><th>Requisito</th><th>Prioridad</th><th>Estado</th><th>Diseño</th><th>Cobertura</th>{canEdit && <th />}</tr></thead><tbody>{trace.rows.map((row) => { const r = row.requirement; return <tr key={r.id}>
            <td><b>{r.code}</b></td><td><span>{r.title}</span>{r.acceptance && <small className="muted requirements-acceptance">{r.acceptance}</small>}</td><td>{PRIORITY_LABELS[r.priority]}</td><td>{STATUS_LABELS[r.status]}</td>
            <td title={[...row.classes.map((item) => item.name), ...row.endpoints.map((item) => `${item.http_method} ${item.class_name}.${item.name}`)].join(", ")}>{row.classes.length} clase{row.classes.length === 1 ? "" : "s"} · {row.endpoints.length} endpoint{row.endpoints.length === 1 ? "" : "s"}</td>
            <td><CoverageChip coverage={row.coverage} /></td>{canEdit && <td><button type="button" className="ghost" onClick={() => setEditing(r)}>Editar</button></td>}</tr>; })}</tbody></table>}
      </>}

      {tab === "matriz" && (!trace.rows.length || !trace.classes.length ? <p className="notice" role="status">La matriz necesita al menos un requisito y una clase.</p> : <>
        {canEdit && <p className="muted">Haga clic en una celda para enlazar o desenlazar la clase del requisito.</p>}
        <div className="requirements-matrix-wrap"><table className="requirements-matrix"><thead><tr><th>Requisito</th>{trace.classes.map((item) => <th key={item.id} title={item.name}><span>{item.name || "Sin nombre"}</span></th>)}<th>Endpoints</th><th>Pruebas</th><th>Cobertura</th></tr></thead><tbody>
          {trace.rows.map((row) => { const linked = new Set(row.classes.map((item) => item.id)); return <tr key={row.requirement.id}><th title={row.requirement.title}>{row.requirement.code}</th>
            {trace.classes.map((item) => <td key={item.id} className={linked.has(item.id) ? "linked" : ""}>{canEdit ? <button type="button" disabled={requirements.busy} aria-pressed={linked.has(item.id)} aria-label={`${linked.has(item.id) ? "Desenlazar" : "Enlazar"} ${item.name} de ${row.requirement.code}`} onClick={() => toggleCell(row, item.id)}>{linked.has(item.id) ? "●" : ""}</button> : linked.has(item.id) ? "●" : ""}</td>)}
            <td>{row.endpoints.length || ""}</td><td>{row.testStatus ? `${row.passed}✓ ${row.failed ? `${row.failed}✗` : ""}` : row.cases ? `${row.cases} sin correr` : ""}</td><td><CoverageChip coverage={row.coverage} /></td></tr>; })}
          <tr className="requirements-matrix-foot"><th>Requisitos</th>{trace.classes.map((item) => { const count = trace.rows.filter((row) => row.classes.some((linked) => linked.id === item.id)).length; return <td key={item.id} className={count ? "" : "uncovered"} title={count ? "" : "Ninguno"}>{count || "!"}</td>; })}<td colSpan={3} /></tr>
        </tbody></table></div>
      </>)}

      {tab === "alertas" && (!trace.alerts.length ? <p className="notice" role="status">Sin alertas: todo requisito funcional tiene diseño y toda clase está justificada por un requisito.</p> :
        <ul className="requirements-alerts">{trace.alerts.map((alert, index) => <li key={`${alert.code}-${alert.ref}-${index}`} className={alert.severity}><span className="requirements-severity">{SEVERITY_LABELS[alert.severity]}</span><b>{alert.title}</b><span>{alert.detail}</span></li>)}</ul>)}

      <div className="requirements-actions">
        <button type="button" className="ghost" disabled={!trace.rows.length} onClick={() => downloadBlob(textBlob(traceabilityCsv(trace), "text/csv"), name("csv"))}>Descargar matriz (.csv)</button>
        <button type="button" className="ghost" disabled={!trace.rows.length} onClick={() => downloadBlob(textBlob(traceabilityReport(diagram.title, trace), "text/markdown"), name("md"))}>Descargar informe (.md)</button>
      </div>
    </>}
  </section></div>;
}
