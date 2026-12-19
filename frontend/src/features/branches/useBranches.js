import { useCallback, useEffect, useState } from "react";
import { json, request } from "../../api.js";

// Branch info of the open board, the branches of a main diagram, creating one, previewing and merging.
export function useBranches(diagramId) {
  const [info, setInfo] = useState(null), [branches, setBranches] = useState([]), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const loadInfo = useCallback(() => request(`/diagrams/${diagramId}/branch-info`).then(setInfo).catch(() => setInfo(null)), [diagramId]);
  const loadBranches = useCallback(() => request(`/diagrams/${diagramId}/branches`).then(setBranches).catch((e) => setError(e.message)), [diagramId]);
  useEffect(() => { setInfo(null); loadInfo(); }, [loadInfo]);
  const run = useCallback(async (call) => {
    setBusy(true); setError("");
    try { return await call(); }
    catch (e) { setError(e.message); return null; }
    finally { setBusy(false); }
  }, []);
  const create = useCallback((name) => run(() => request(`/diagrams/${diagramId}/branches`, json("POST", { name }))), [diagramId, run]);
  const preview = useCallback(() => run(() => request(`/diagrams/${diagramId}/merge-preview`)), [diagramId, run]);
  const merge = useCallback((choices) => run(() => request(`/diagrams/${diagramId}/merge`, json("POST", { choices }))), [diagramId, run]);
  return { info, branches, error, busy, loadInfo, loadBranches, create, preview, merge, dismissError: () => setError("") };
}
