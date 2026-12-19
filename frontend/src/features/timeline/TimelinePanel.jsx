import { useEffect, useMemo, useRef, useState } from "react";
import { diagramToSvg } from "../export/diagram-svg.js";
import { changeMarks, comparisonView, countMarks, nextFrame, svgDataUrl, toEditorShape, versionLabel } from "./timeline-model.js";
import { useTimeline } from "./useTimeline.js";

const FRAME_MS = 1100;

function Drawing({ diagram, marks, alt }) {
  const url = useMemo(() => svgDataUrl(diagramToSvg(diagram, {}, marks).svg), [diagram, marks]);
  return <div className="timeline-drawing"><img src={url} alt={alt} /></div>;
}

function Legend({ marks }) {
  const counts = countMarks(marks);
  if (!counts.added && !counts.changed && !counts.removed) return <p className="muted timeline-legend">Sin cambios de diseño en este paso.</p>;
  return <p className="timeline-legend">{counts.added > 0 && <span className="added">{counts.added} agregado(s)</span>}{counts.changed > 0 && <span className="changed">{counts.changed} modificado(s)</span>}{counts.removed > 0 && <span className="removed">{counts.removed} eliminado(s)</span>}</p>;
}

export function TimelinePanel({ diagramId, readOnly, onClose }) {
  const timeline = useTimeline(diagramId);
  const [tab, setTab] = useState("replay"), [index, setIndex] = useState(null), [playing, setPlaying] = useState(false);
  const [pair, setPair] = useState({ a: null, b: null }), [comparison, setComparison] = useState(null), [comparing, setComparing] = useState(false);
  const timer = useRef(null);
  const versions = timeline.versions, last = versions.length - 1;
  const current = versions[index ?? last], previous = versions[(index ?? last) - 1];

  useEffect(() => { if (versions.length && index === null) setIndex(last); }, [versions.length, index, last]);
  useEffect(() => { if (versions.length >= 2 && pair.a === null) setPair({ a: versions[0].number, b: versions[last].number }); }, [versions, last, pair.a]);
  useEffect(() => {
    if (!playing) return undefined;
    timer.current = setTimeout(() => { const next = nextFrame(index ?? 0, versions.length); if (next === null) setPlaying(false); else setIndex(next); }, FRAME_MS);
    return () => clearTimeout(timer.current);
  }, [playing, index, versions.length]);
  useEffect(() => { const close = (event) => { if (event.key === "Escape") onClose(); }; addEventListener("keydown", close); return () => removeEventListener("keydown", close); }, [onClose]);

  const play = () => { if (!playing && (index ?? last) >= last) setIndex(0); setPlaying(!playing); };
  const runCompare = async () => {
    if (pair.a === null || pair.b === null) return;
    setComparing(true);
    try { const [a, b] = pair.a <= pair.b ? [pair.a, pair.b] : [pair.b, pair.a]; setComparison(await timeline.compare(a, b)); }
    catch (e) { setComparison({ error: e.message }); }
    finally { setComparing(false); }
  };
  const restore = async () => {
    if (!current || !window.confirm(`¿Restaurar el diagrama a la versión ${current.number}? Se guarda como una versión nueva, así que también se puede deshacer.`)) return;
    if (await timeline.restore(current.number)) { setIndex(null); setPlaying(false); }
  };
  const view = comparison && !comparison.error ? comparisonView(comparison.before, comparison.after) : null;

  return <div className="modal-backdrop estimation-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}><section className="estimation-modal timeline-modal" role="dialog" aria-modal="true" aria-labelledby="timeline-title">
    <div className="modal-heading"><div><p className="eyebrow">HISTORIAL DEL DISEÑO</p><h2 id="timeline-title">Línea de tiempo</h2></div><button type="button" className="ghost" onClick={onClose} aria-label="Cerrar">×</button></div>
    <p className="muted">Cada cambio guardado del diagrama es una versión: reproducí cómo se construyó, compará dos momentos o volvé a uno anterior.</p>
    {timeline.error && <p className="notice estimation-warning" role="alert">{timeline.error} <button type="button" className="ghost" onClick={timeline.dismissError}>Ocultar</button></p>}
    <div className="requirements-tabs" role="tablist">{[["replay", "Reproducir"], ["compare", "Comparar"]].map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? "active" : "ghost"} onClick={() => { setTab(id); setPlaying(false); }}>{label}</button>)}</div>
    {timeline.loading && !versions.length ? <p className="muted">Cargando versiones…</p> : !versions.length ? <p className="notice">Todavía no hay versiones.</p> : tab === "replay" ? <>
      <div className="timeline-controls">
        <button type="button" onClick={play} aria-label={playing ? "Pausar" : "Reproducir la evolución"}>{playing ? "⏸ Pausar" : "▶ Reproducir"}</button>
        <button type="button" className="ghost" disabled={(index ?? last) <= 0} onClick={() => { setPlaying(false); setIndex((index ?? last) - 1); }} aria-label="Versión anterior">◀</button>
        <input type="range" min={0} max={last} value={index ?? last} onChange={(event) => { setPlaying(false); setIndex(Number(event.target.value)); }} aria-label="Elegir versión" />
        <button type="button" className="ghost" disabled={(index ?? last) >= last} onClick={() => { setPlaying(false); setIndex((index ?? last) + 1); }} aria-label="Versión siguiente">▶</button>
        <span className="timeline-position">{(index ?? last) + 1} / {versions.length}</span>
      </div>
      {current && <div className="timeline-step">
        <div className="timeline-step-head"><b>{versionLabel(current)}</b>{(index ?? last) === last && <span className="requirements-chip verificado">actual</span>}</div>
        <ul>{current.summary.map((line, i) => <li key={i}>{line}</li>)}{current.more > 0 && <li className="muted">… y {current.more} cambio(s) más</li>}</ul>
        <Legend marks={changeMarks(previous?.snapshot, current.snapshot)} />
        <Drawing diagram={toEditorShape(current.snapshot)} marks={changeMarks(previous?.snapshot, current.snapshot)} alt={`Diagrama en la versión ${current.number}`} />
        {!readOnly && (index ?? last) !== last && <div className="requirements-actions"><span /><button type="button" disabled={timeline.busy} onClick={restore}>{timeline.busy ? "Restaurando…" : `Restaurar la versión ${current.number}`}</button></div>}
      </div>}
    </> : <>
      <div className="timeline-compare-pick">
        {["a", "b"].map((key) => <label key={key} className="estimation-field"><span>{key === "a" ? "Desde" : "Hasta"}</span><select value={pair[key] ?? ""} onChange={(event) => { setPair({ ...pair, [key]: Number(event.target.value) }); setComparison(null); }}>{versions.map((v) => <option key={v.number} value={v.number}>{versionLabel(v)}</option>)}</select></label>)}
        <button type="button" disabled={comparing || pair.a === pair.b} onClick={runCompare}>{comparing ? "Comparando…" : "Comparar"}</button>
      </div>
      {comparison?.error && <p className="notice estimation-warning">{comparison.error}</p>}
      {view && <div className="timeline-step">
        <div className="timeline-step-head"><b>De la versión {comparison.a} a la {comparison.b}</b></div>
        {comparison.summary.length ? <ul>{comparison.summary.map((line, i) => <li key={i}>{line}</li>)}</ul> : <p className="muted">No hay diferencias de diseño entre esas versiones.</p>}
        <Legend marks={view.marks} />
        <Drawing diagram={view.diagram} marks={view.marks} alt={`Diferencias entre las versiones ${comparison.a} y ${comparison.b}`} />
      </div>}
    </>}
  </section></div>;
}
