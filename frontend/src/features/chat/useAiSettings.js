import { useCallback, useEffect, useState } from "react";
import { json, request } from "../../api.js";
import { providerOf } from "./ai-provider.js";

// Per-diagram AI switches and which AI answers (Gemini or the local model). Everyone can read them; only the owner can change them
// (the backend enforces it). `providers` says whether each AI can answer now, so the panel can warn before choosing one that is down.
export function useAiSettings({ diagramId, subscribe }) {
  const [settings, setSettings] = useState({ ai_enabled: true, ai_can_edit: true, ai_requires_approval: true, ai_provider: "gemini" }), [saving, setSaving] = useState(false), [error, setError] = useState("");
  const [providers, setProviders] = useState([]);
  const refreshProviders = useCallback(() => request("/ai/providers").then(setProviders).catch(() => setProviders([])), []);
  useEffect(() => { let alive = true; request(`/diagrams/${diagramId}/ai-settings`).then((value) => { if (alive) setSettings(value); }).catch(() => {}); return () => { alive = false; }; }, [diagramId]);
  useEffect(() => { refreshProviders(); }, [refreshProviders]);
  useEffect(() => subscribe((event) => { if (event.event === "ai.settings") setSettings({ ai_enabled: !!event.ai_enabled, ai_can_edit: !!event.ai_can_edit, ai_requires_approval: event.ai_requires_approval !== false, ai_provider: providerOf(event) }); }), [subscribe]);
  const update = useCallback(async (patch) => {
    setSaving(true); setError("");
    try { setSettings(await request(`/diagrams/${diagramId}/ai-settings`, json("PUT", { ...settings, ...patch }))); }
    catch (e) { setError(e.message); }
    finally { setSaving(false); }
  }, [diagramId, settings]);
  return { settings, saving, error, update, providers, refreshProviders };
}
