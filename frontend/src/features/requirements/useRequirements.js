import { useCallback, useEffect, useState } from "react";
import { json, request } from "../../api.js";

// Requirements of a diagram. The list is refetched when the backend announces `requirements.changed` (anyone created, edited or deleted one).
export function useRequirements({ diagramId, subscribe }) {
  const [items, setItems] = useState([]), [loaded, setLoaded] = useState(false), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const load = useCallback(() => request(`/diagrams/${diagramId}/requirements`).then((list) => { setItems(list); setError(""); }).catch((e) => setError(e.message)).finally(() => setLoaded(true)), [diagramId]);
  useEffect(() => { setItems([]); setLoaded(false); load(); }, [load]);
  useEffect(() => subscribe((event) => { if (event.event === "requirements.changed") load(); }), [subscribe, load]);
  const run = useCallback(async (call) => {
    setBusy(true); setError("");
    try { const result = await call(); await load(); return result; }
    catch (e) { setError(e.message); return null; }
    finally { setBusy(false); }
  }, [load]);
  const create = useCallback((body) => run(() => request(`/diagrams/${diagramId}/requirements`, json("POST", body))), [diagramId, run]);
  const update = useCallback((id, body) => run(() => request(`/requirements/${id}`, json("PATCH", body))), [run]);
  const remove = useCallback((id) => run(() => request(`/requirements/${id}`, { method: "DELETE" })), [run]);
  const dismissError = useCallback(() => setError(""), []);
  return { items, loaded, error, busy, create, update, remove, dismissError };
}
