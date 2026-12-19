import { useEffect, useMemo, useState } from "react";
import { diagramToSvg } from "../export/diagram-svg.js";
import { countMarks, formatWhen, svgDataUrl } from "../timeline/timeline-model.js";
import { SIDE_LABELS, allChosen, boardHash, branchLine, conflictValue, mergeView } from "./branch-model.js";

function useEscape(onClose) {
  useEffect(() => { const close = (event) => { if (event.key === "Escape") onClose(); }; addEventListener("keydown", close); return () => removeEventListener("keydown", close); }, [onClose]);
}

const Shell = ({ title, eyebrow, onClose, children }) => <div className="modal-backdrop estimation-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}><section className="estimation-modal branches-modal" role="dialog" aria-modal="true" aria-label={title}>
  <div className="modal-heading"><div><p className="eyebrow">{eyebrow}</p><h2>{title}</h2></div><button type="button" className="ghost" onClick={onClose} aria-label="Cerrar">×</button></div>
  {children}
</section></div>;

/** In a main diagram: its branches, and creating a new one. */
export function BranchesPanel({ branches: state, readOnly, onClose }) {
  const [name, setName] = useState("");
  useEscape(onClose);
  useEffect(() => { state.loadBranches(); }, [state.loadBranches]);
  const create = async (event) => {
    event.preventDefault();
    const created = await state.create(name.trim());
    if (created) { onClose(); location.hash = boardHash(created.id); }
  };
  return <Shell title="Ramas de diseño" eyebrow="EXPLORAR ALTERNATIVAS" onClose={onClose}>
    <p className="muted">Una rama es una copia del diagrama para probar una alternativa sin tocar el diseño principal. Cuando esté lista, se compara y se fusiona: los cambios de los dos lados se combinan y, si chocan, el equipo elige cuál queda.</p>
    {state.error && <p className="notice estimation-warning" role="alert">{state.error} <button type="button" className="ghost" onClick={state.dismissError}>Ocultar</button></p>}
    {!readOnly && <form className="branches-new" onSubmit={create}>
      <label className="estimation-field"><span>Nueva rama</span><input value={name} maxLength={60} placeholder="por ejemplo: pagos-con-strategy" onChange={(event) => setName(event.target.value)} /></label>
      <button type="submit" disabled={state.busy || !name.trim()}>{state.busy ? "Creando…" : "Crear y abrir"}</button>
    </form>}
    {!state.branches.length ? <p className="notice">Este diagrama todavía no tiene ramas.</p> :
      <ul className="branches-list">{state.branches.map((b) => <li key={b.id}>
        <div><b>{b.name}</b><small className="muted">{b.created_by ? `${b.created_by} · ` : ""}{formatWhen(b.created_at)}</small><small>{branchLine(b)}</small></div>
        <button type="button" className="ghost" onClick={() => { onClose(); location.hash = boardHash(b.id); }}>Abrir</button>
      </li>)}</ul>}
  </Shell>;
}

function Drawing({ view }) {
  const url = useMemo(() => svgDataUrl(diagramToSvg(view.diagram, {}, view.marks).svg), [view]);
  return <div className="timeline-drawing"><img src={url} alt="Cómo quedaría el diagrama principal después de fusionar" /></div>;
}

/** In a branch: compare with the main diagram, resolve conflicts and merge. */
export function MergePanel({ branches: state, info, onClose }) {
  const [preview, setPreview] = useState(null), [choices, setChoices] = useState({}), [result, setResult] = useState(null);
  useEscape(onClose);
  useEffect(() => { state.preview().then((value) => value && setPreview(value)); }, [state.preview]);
  const view = preview ? mergeView(preview) : null, counts = view ? countMarks(view.marks) : null;
  const merge = async () => {
    const done = await state.merge(choices);
    if (done) { setResult(done); state.loadInfo(); }
  };
  return <Shell title={`Fusionar la rama ${info?.name || ""}`} eyebrow={`EN ${String(info?.of_title || "el diagrama principal").toUpperCase()}`} onClose={onClose}>
    {state.error && <p className="notice estimation-warning" role="alert">{state.error} <button type="button" className="ghost" onClick={state.dismissError}>Ocultar</button></p>}
    {result ? <>
      <p className="notice" role="status">Listo: se fusionaron {result.changes.length} cambio(s) en {info?.of_title}. La rama sigue abierta: si seguís trabajando acá, la próxima fusión trae solo lo nuevo.</p>
      {result.changes.length > 0 && <ul className="branches-changes">{result.changes.map((line, i) => <li key={i}>{line}</li>)}</ul>}
      <div className="requirements-actions"><span /><button type="button" onClick={() => { onClose(); location.hash = boardHash(info.of); }}>Ir al diagrama principal</button></div>
    </> : !preview ? <p className="muted">Comparando la rama con el diagrama principal…</p> : <>
      <div className="branches-columns">
        <div><h3>Cambios en la rama</h3>{preview.branch_changes.length ? <ul className="branches-changes">{preview.branch_changes.map((l, i) => <li key={i}>{l}</li>)}</ul> : <p className="muted">Sin cambios.</p>}</div>
        <div><h3>Cambios en el principal desde que se creó</h3>{preview.main_changes.length ? <ul className="branches-changes">{preview.main_changes.map((l, i) => <li key={i}>{l}</li>)}</ul> : <p className="muted">Sin cambios.</p>}</div>
      </div>
      {preview.conflicts.length > 0 && <>
        <h3>Conflictos ({preview.conflicts.length})</h3>
        <p className="muted">Los dos lados cambiaron lo mismo de forma distinta: elegí qué versión queda en el diagrama principal.</p>
        <ul className="branches-conflicts">{preview.conflicts.map((c) => <li key={c.id}>
          <p>{c.text}</p>
          <div role="radiogroup" aria-label={c.text}>{["main", "branch"].map((side) => <label key={side} className={choices[c.id] === side ? "chosen" : ""}>
            <input type="radio" name={c.id} checked={choices[c.id] === side} onChange={() => setChoices({ ...choices, [c.id]: side })} />
            <span><b>{SIDE_LABELS[side]}</b> {conflictValue(c[side])}</span>
          </label>)}</div>
        </li>)}</ul>
      </>}
      <h3>Cómo quedaría {preview.main.title}</h3>
      {preview.result_changes.length ? <ul className="branches-changes">{preview.result_changes.map((l, i) => <li key={i}>{l}</li>)}</ul> : <p className="muted">La fusión no cambiaría nada: el principal ya tiene todo lo de la rama.</p>}
      {counts && <p className="timeline-legend">{counts.added > 0 && <span className="added">{counts.added} agregado(s)</span>}{counts.changed > 0 && <span className="changed">{counts.changed} modificado(s)</span>}{counts.removed > 0 && <span className="removed">{counts.removed} eliminado(s)</span>}</p>}
      <Drawing view={view} />
      <div className="requirements-actions">
        <span className="muted">{preview.can_merge ? "" : "Para fusionar hace falta poder editar el diagrama principal."}</span>
        <button type="button" disabled={!preview.can_merge || state.busy || !allChosen(preview.conflicts, choices) || !preview.result_changes.length} onClick={merge}>{state.busy ? "Fusionando…" : `Fusionar en ${preview.main.title}`}</button>
      </div>
    </>}
  </Shell>;
}

/** Banner on a branch's board. */
export function BranchBanner({ info, onMerge }) {
  if (!info?.is_branch) return null;
  return <aside className="import-warning branch-banner" role="status">
    <strong>Rama {info.name}</strong>
    <span>Estás en una rama de <b>{info.of_title || "el diagrama principal"}</b>: lo que cambies acá no lo afecta hasta que fusiones.{info.merges ? ` Fusionada ${info.merges} ${info.merges === 1 ? "vez" : "veces"}.` : ""}</span>
    <button type="button" onClick={onMerge}>Comparar y fusionar</button>
    <button type="button" className="ghost" onClick={() => { location.hash = boardHash(info.of); }}>Ir al principal</button>
  </aside>;
}
