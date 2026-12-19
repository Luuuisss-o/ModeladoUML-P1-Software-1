import { useCallback, useEffect, useState } from "react";
import { json, request } from "../../api.js";

// Versions of the diagram (each with its snapshot, for replay), comparison of two versions and restore.
export function useTimeline(diagramId) {
  const [versions, setVersions] = useState([]), [loading, setLoading] = useState(true), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    setLoading(true);
    return request(`/diagrams/${diagramId}/versions?snapshots=true`).then((list) => { setVersions(list); setError(""); return list; }).catch((e) => setError(e.message)).finally(() => setLoading(false));
  }, [diagramId]);
  useEffect(() => { load(); }, [load]);
  const compare = useCallback((a, b) => request(`/diagrams/${diagramId}/versions/compare?a=${a}&b=${b}`), [diagramId]);
  const restore = useCallback(async (number) => {
    setBusy(true); setError("");
    try { await request(`/diagrams/${diagramId}/versions/${number}/restore`, json("POST", {})); await load(); return true; }
    catch (e) { setError(e.message); return false; }
    finally { setBusy(false); }
  }, [diagramId, load]);
  return { versions, loading, error, busy, load, compare, restore, dismissError: () => setError("") };
}
