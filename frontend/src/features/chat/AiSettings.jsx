import { PROVIDER_HELP, PROVIDER_LABELS, providerOf, providerStatus } from "./ai-provider.js";

// Status line for everyone; switches and the choice of AI (Gemini or the local model) for the diagram owner.
export function AiSettings({ settings, canManage, saving, error, onChange, providers = [], onRefreshProviders }) {
  const status = !settings.ai_enabled ? "La IA está desactivada en este diagrama." : !settings.ai_can_edit ? "La IA responde, pero no puede editar el diagrama." : "";
  const provider = providerStatus(settings, providers), current = providerOf(settings);
  const providerLine = settings.ai_enabled && <p className={`board-chat-ai-provider${provider.available === false ? " down" : ""}`} role="status">{provider.text}</p>;
  if (!canManage) return <>{status && <p className="board-chat-ai-status" role="status">{status}</p>}{providerLine}</>;
  return <details className="board-chat-ai-settings" onToggle={(event) => event.currentTarget.open && onRefreshProviders?.()}>
    <summary>Ajustes de la IA · {PROVIDER_LABELS[current]}{(status || provider.available === false) && <span className="board-chat-ai-flag"> · limitada</span>}</summary>
    {providerLine}
    <fieldset className="board-chat-ai-providers" disabled={saving || !settings.ai_enabled}>
      <legend>IA por defecto del diagrama</legend>
      {Object.keys(PROVIDER_LABELS).map((id) => { const info = providers.find((item) => item.id === id); return <label key={id} title={PROVIDER_HELP[id]}>
        <input type="radio" name="ai-provider" value={id} checked={current === id} onChange={() => onChange({ ai_provider: id })} />
        <span><b>{PROVIDER_LABELS[id]}</b>{info && <small>{info.model} · {info.available ? "lista" : info.detail}</small>}</span>
      </label>; })}
    </fieldset>
    <label><input type="checkbox" checked={settings.ai_enabled} disabled={saving} onChange={(event) => onChange({ ai_enabled: event.target.checked })} /> IA activa</label>
    <label><input type="checkbox" checked={settings.ai_can_edit} disabled={saving || !settings.ai_enabled} onChange={(event) => onChange({ ai_can_edit: event.target.checked })} /> La IA puede editar el diagrama</label>
    <label><input type="checkbox" checked={settings.ai_requires_approval !== false} disabled={saving || !settings.ai_enabled || !settings.ai_can_edit} onChange={(event) => onChange({ ai_requires_approval: event.target.checked })} /> Los cambios de la IA requieren la aprobación del equipo</label>
    {error && <p className="error" role="alert">{error}</p>}
  </details>;
}
