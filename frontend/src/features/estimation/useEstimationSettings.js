import { useCallback, useState } from "react";
import { DEFAULT_SETTINGS, normalizeSettings } from "./cocomo.js";

const storageKey = (diagramId) => `uml:estimation:${diagramId}`;

function load(diagramId) {
  try { return normalizeSettings(JSON.parse(localStorage.getItem(storageKey(diagramId)) || "{}")); } catch { return normalizeSettings({}); }
}

// What-if parameters are personal: they are kept per diagram in this browser and never change the shared diagram.
export function useEstimationSettings(diagramId) {
  const [settings, setSettings] = useState(() => load(diagramId));
  const save = useCallback((next) => {
    const value = normalizeSettings(next);
    setSettings(value);
    try { localStorage.setItem(storageKey(diagramId), JSON.stringify(value)); } catch { /* storage full or blocked: keep the in-memory value */ }
  }, [diagramId]);
  const update = useCallback((patch) => save({ ...settings, ...patch }), [save, settings]);
  const reset = useCallback(() => save(DEFAULT_SETTINGS), [save]);
  return { settings, update, reset };
}
