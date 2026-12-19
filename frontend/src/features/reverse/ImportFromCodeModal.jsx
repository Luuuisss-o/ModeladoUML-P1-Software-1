import { useEffect, useState } from "react";
import { request } from "../../api.js";
import { applyPhotoProposal } from "../photo-import/vision.js";
import { ACCEPTED_FILES, isAcceptedFile, memberSummary, relationText, selectionCounts, toggleClass } from "./reverse-model.js";

// Reverse engineering: an existing Java project (ZIP of its sources or one .java) -> proposal -> review -> added to this diagram.
export function ImportFromCodeModal({ diagramId, onClose, onApplied }) {
  const [file, setFile] = useState(null), [proposal, setProposal] = useState(null), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  useEffect(() => { const close = (event) => { if (event.key === "Escape" && !busy) onClose(); }; addEventListener("keydown", close); return () => removeEventListener("keydown", close); }, [onClose, busy]);
  const analyze = async () => {
    if (!file) return;
    setBusy(true); setError(""); setProposal(null);
    try {
      const body = new FormData(); body.append("file", file);
      setProposal(await request(`/diagrams/${diagramId}/reverse/java`, { method: "POST", body }));
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };
  const apply = async () => {
    setBusy(true); setError("");
    try { const updated = await applyPhotoProposal(proposal, diagramId); onApplied(updated, proposal.warnings || []); }
    catch (e) { setError(e.message); setBusy(false); }
  };
  const counts = selectionCounts(proposal);
  return <div className="modal-backdrop estimation-backdrop" onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}><section className="estimation-modal reverse-modal" role="dialog" aria-modal="true" aria-labelledby="reverse-title">
    <div className="modal-heading"><div><p className="eyebrow">INGENIERÍA INVERSA</p><h2 id="reverse-title">Importar desde código Java</h2></div><button type="button" className="ghost" onClick={onClose} disabled={busy} aria-label="Cerrar">×</button></div>
    <p className="muted">Subí un ZIP con los fuentes de un proyecto existente (o un archivo .java). Se reconstruyen las clases, sus atributos y métodos, la herencia y las relaciones con multiplicidades a partir de las anotaciones JPA (@ManyToOne, @OneToMany, @OneToOne, @ManyToMany, @Embedded). Si el proyecto no usa JPA, se toman sus clases comunes. Revisá la propuesta antes de agregarla.</p>
    <div className="reverse-upload">
      <input type="file" accept={ACCEPTED_FILES} aria-label="Proyecto Java (.zip o .java)" onChange={(event) => { const picked = event.target.files?.[0] || null; setFile(picked); setProposal(null); setError(picked && !isAcceptedFile(picked.name) ? "Elegí un .zip o un .java." : ""); }} />
      <button type="button" disabled={!file || busy || !isAcceptedFile(file?.name)} onClick={analyze}>{busy && !proposal ? "Analizando…" : "Analizar proyecto"}</button>
    </div>
    {error && <p className="notice estimation-warning" role="alert">{error}</p>}
    {proposal && <>
      <h3>{proposal.classes.length} clase(s) y {proposal.relations.length} relación(es) en «{proposal.project_name}»</h3>
      <ul className="reverse-classes">{proposal.classes.map((item) => <li key={item.id}>
        <label><input type="checkbox" checked={item.selected !== false} onChange={(event) => setProposal(toggleClass(proposal, item.id, event.target.checked))} /><b>{item.name}</b></label>
        <small className="muted">{memberSummary(item) || "sin atributos ni métodos"}</small>
      </li>)}</ul>
      {proposal.relations.length > 0 && <details className="estimation-details" open><summary>Relaciones ({counts.relations} se agregan)</summary><ul className="branches-changes">{proposal.relations.map((r) => <li key={r.id} className={r.selected === false ? "muted" : ""}>{relationText(r)}</li>)}</ul></details>}
      {proposal.warnings?.length > 0 && <details className="estimation-details"><summary>Avisos ({proposal.warnings.length})</summary><ul>{proposal.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></details>}
      <div className="requirements-actions"><span className="muted">Las clases se ubican junto a las existentes; después podés usar «Ordenar».</span><button type="button" disabled={busy || !counts.classes} onClick={apply}>{busy ? "Agregando…" : `Agregar ${counts.classes} clase(s) al diagrama`}</button></div>
    </>}
  </section></div>;
}
