import { useCallback, useState } from "react";
import { json, request } from "../../api.js";
import { autoLayout, layoutChanges } from "./auto-layout.js";

const moveAll = (moves) => Promise.all(moves.map((move) => request(`/classes/${move.id}`, json("PATCH", { x: move.x, y: move.y }))));

// Applies the automatic layout through the normal class PATCH, so collaborators receive it in real time.
export function useAutoLayout({ diagram, classDimensions, mutate, setError }) {
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(null);
  const apply = useCallback(async () => {
    if (!diagram || busy) return;
    const changes = layoutChanges(diagram, autoLayout(diagram, classDimensions));
    if (!changes.length) { setNotice({ message: "El diagrama ya está ordenado.", undo: null }); return; }
    setBusy(true);
    setError("");
    try {
      await mutate(() => moveAll(changes));
      setNotice({ message: `Se reubicaron ${changes.length} ${changes.length === 1 ? "clase" : "clases"}.`, undo: changes.map((change) => ({ id: change.id, ...change.previous })) });
    } catch (error) {
      setError(error.message || "No se pudo ordenar el diagrama.");
    } finally {
      setBusy(false);
    }
  }, [diagram, classDimensions, mutate, setError, busy]);
  const undo = useCallback(async () => {
    const moves = notice?.undo;
    if (!moves?.length || busy) return;
    setBusy(true);
    setError("");
    try {
      // Classes deleted in the meantime are skipped.
      const present = new Set((diagram?.classes || []).map((item) => item.id));
      await mutate(() => moveAll(moves.filter((move) => present.has(move.id))));
      setNotice(null);
    } catch (error) {
      setError(error.message || "No se pudo deshacer el ordenamiento.");
    } finally {
      setBusy(false);
    }
  }, [notice, diagram, mutate, setError, busy]);
  return { busy, notice, apply, undo, dismiss: () => setNotice(null) };
}
