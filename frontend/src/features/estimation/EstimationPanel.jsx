import { useEffect, useMemo, useState } from "react";
import { EFFORT_MULTIPLIERS, RATING_LABELS, SCALE_FACTORS, cocomoEstimate } from "./cocomo.js";
import { COUNTING_RULES, estimationReport, formatMoney, formatNumber } from "./estimation-report.js";
import { LEVELS, TYPE_LABELS, functionPoints } from "./function-points.js";
import { useEstimationSettings } from "./useEstimationSettings.js";
import { exportFileName } from "../export/diagram-text.js";
import { downloadBlob, textBlob } from "../export/download.js";

// Keeps the typed text while it is not a valid number yet, and commits only valid values.
function NumberField({ label, value, min = 0, step = 1, onCommit }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return <label className="estimation-field"><span>{label}</span><input type="number" min={min} step={step} value={text} onChange={(event) => { setText(event.target.value); const next = Number(event.target.value); if (event.target.value !== "" && Number.isFinite(next) && next >= min) onCommit(next); }} onBlur={() => setText(String(value))} /></label>;
}

function RatingField({ id, factor, value, onChange }) {
  return <label className="estimation-field" title={factor.help}><span>{id} · {factor.label}</span><select aria-label={`${id} ${factor.label}`} value={value} onChange={(event) => onChange(event.target.value)}>{Object.entries(factor.values).map(([rating, number]) => <option key={rating} value={rating}>{RATING_LABELS[rating]} ({number})</option>)}</select></label>;
}

export function EstimationPanel({ diagram, endpoints = [], diagramId, onClose }) {
  const { settings, update, reset } = useEstimationSettings(diagramId);
  const fp = useMemo(() => functionPoints(diagram, endpoints), [diagram, endpoints]);
  const estimate = useMemo(() => cocomoEstimate(fp.ufp, settings), [fp.ufp, settings]);
  const pendingEndpoints = endpoints.filter((endpoint) => endpoint?.status === "proposed").length;
  useEffect(() => { const close = (event) => { if (event.key === "Escape") onClose(); }; addEventListener("keydown", close); return () => removeEventListener("keydown", close); }, [onClose]);
  const download = () => downloadBlob(textBlob(estimationReport(diagram.title, fp, estimate), "text/markdown"), exportFileName(`estimacion ${diagram.title || ""}`, "md"));
  const kpis = [
    ["Puntos de función", String(fp.ufp), "sin ajustar (IFPUG)"],
    ["Tamaño", `${formatNumber(estimate.ksloc, 2)} KSLOC`, `${formatNumber(estimate.sloc, 0)} líneas de Java`],
    ["Esfuerzo", `${formatNumber(estimate.effort)} persona-mes`, `${formatNumber(estimate.hours, 0)} horas`],
    ["Duración", `${formatNumber(estimate.duration)} meses`, "calendario nominal"],
    ["Equipo", `${formatNumber(estimate.staff)} personas`, "promedio"],
    ["Costo", formatMoney(estimate.cost, settings.currency), `${settings.hourlyRate} ${settings.currency}/hora`],
  ];

  return <div className="modal-backdrop estimation-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}><section className="estimation-modal" role="dialog" aria-modal="true" aria-labelledby="estimation-title">
    <div className="modal-heading"><div><p className="eyebrow">PUNTOS DE FUNCIÓN · COCOMO II</p><h2 id="estimation-title">Estimación de esfuerzo</h2></div><button type="button" className="ghost" onClick={onClose} aria-label="Cerrar">×</button></div>
    <p className="muted">Calculada en vivo desde las clases, relaciones y métodos del diagrama. Cambia al editar el modelo.</p>
    <div className="estimation-kpis">{kpis.map(([label, value, hint]) => <article key={label} className="estimation-kpi"><small>{label}</small><strong>{value}</strong><span>{hint}</span></article>)}</div>
    {!fp.files.length && <p className="notice" role="status">El diagrama no tiene clases todavía: agregue clases para obtener una estimación.</p>}
    {estimate.belowCalibration && <p className="notice estimation-warning" role="status">El tamaño es menor a 2 KSLOC. COCOMO II está calibrado con proyectos más grandes: use el resultado como referencia, no como compromiso.</p>}
    {pendingEndpoints > 0 && <p className="muted">{pendingEndpoints} endpoint{pendingEndpoints === 1 ? "" : "s"} de la IA pendiente{pendingEndpoints === 1 ? "" : "s"} no se cuenta{pendingEndpoints === 1 ? "" : "n"} hasta aprobarse.</p>}

    <h3>Puntos de función por tipo</h3>
    <table className="estimation-table"><thead><tr><th>Tipo</th><th>Cantidad</th><th>Puntos</th></tr></thead><tbody>{["ILF", "EI", "EO", "EQ"].map((type) => <tr key={type}><td>{TYPE_LABELS[type]}</td><td>{fp.counts[type]}</td><td>{fp.byType[type]}</td></tr>)}<tr className="estimation-total"><td>Total</td><td /><td>{fp.ufp}</td></tr></tbody></table>

    <details className="estimation-details"><summary>Archivos lógicos internos ({fp.files.length})</summary><table className="estimation-table"><thead><tr><th>Clase</th><th title="Datos elementales">DET</th><th title="Registros">RET</th><th>Complejidad</th><th>Puntos</th></tr></thead><tbody>{fp.files.map((file) => <tr key={file.classId}><td>{file.name}</td><td title={`${file.detail.own} propios, ${file.detail.inherited} heredados, ${file.detail.references} referencias + id`}>{file.det}</td><td>{file.ret}</td><td>{LEVELS[file.level]}</td><td>{file.points}</td></tr>)}</tbody></table></details>
    <details className="estimation-details"><summary>Transacciones ({fp.transactions.length})</summary><table className="estimation-table"><thead><tr><th>Operación</th><th>Origen</th><th>Tipo</th><th title="Archivos referenciados">FTR</th><th>DET</th><th>Complejidad</th><th>Puntos</th></tr></thead><tbody>{fp.transactions.map((entry, index) => <tr key={`${entry.name}-${index}`}><td>{entry.name}</td><td>{entry.origin}</td><td>{entry.type}</td><td>{entry.ftr}</td><td>{entry.det}</td><td>{LEVELS[entry.level]}</td><td>{entry.points}</td></tr>)}</tbody></table></details>

    <details className="estimation-details" open><summary>Supuestos del proyecto</summary>
      <p className="muted">Se guardan solo en este navegador para este diagrama; no cambian el diagrama compartido.</p>
      <div className="estimation-grid">
        <NumberField label="Líneas de Java por punto" value={settings.slocPerFp} min={1} onCommit={(slocPerFp) => update({ slocPerFp })} />
        <NumberField label="Horas por persona-mes" value={settings.hoursPerMonth} min={1} onCommit={(hoursPerMonth) => update({ hoursPerMonth })} />
        <NumberField label="Tarifa por hora" value={settings.hourlyRate} step={0.5} onCommit={(hourlyRate) => update({ hourlyRate })} />
        <label className="estimation-field"><span>Moneda</span><input value={settings.currency} maxLength={8} onChange={(event) => event.target.value.trim() && update({ currency: event.target.value })} /></label>
      </div>
      <h4>Factores de escala</h4>
      <div className="estimation-grid">{Object.entries(SCALE_FACTORS).map(([key, factor]) => <RatingField key={key} id={key} factor={factor} value={settings.scaleFactors[key]} onChange={(rating) => update({ scaleFactors: { ...settings.scaleFactors, [key]: rating } })} />)}</div>
      <h4>Multiplicadores de esfuerzo</h4>
      <div className="estimation-grid">{Object.entries(EFFORT_MULTIPLIERS).map(([key, factor]) => <RatingField key={key} id={key} factor={factor} value={settings.multipliers[key]} onChange={(rating) => update({ multipliers: { ...settings.multipliers, [key]: rating } })} />)}</div>
      <p className="muted">Exponente E = {formatNumber(estimate.exponent, 4)} · producto de multiplicadores = {formatNumber(estimate.multipliers, 3)}</p>
    </details>
    <details className="estimation-details"><summary>Reglas de conteo</summary><ul>{COUNTING_RULES.map((rule) => <li key={rule}>{rule}</li>)}</ul></details>
    <div className="form-actions"><button type="button" onClick={download}>Descargar informe (.md)</button><button type="button" className="ghost" onClick={reset}>Restablecer supuestos</button></div>
  </section></div>;
}
