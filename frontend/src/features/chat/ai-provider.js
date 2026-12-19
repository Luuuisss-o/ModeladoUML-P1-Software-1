// Which AI answers in a diagram: Gemini in the cloud or the team's own local model (Ollama). Pure: no React, no DOM.
export const PROVIDER_LABELS = { gemini: "Gemini (nube)", local: "IA local (Ollama)" };
export const PROVIDER_HELP = {
  gemini: "Modelo de Google en la nube. Necesita GEMINI_API_KEY en el servidor.",
  local: "Modelo propio servido por Ollama en un servidor del equipo: el diagrama y el chat no salen de ese servidor.",
};

export const providerOf = (settings) => (settings?.ai_provider === "local" ? "local" : "gemini");

// The provider of the diagram with what the server says about it (model, whether it can answer now).
export function providerStatus(settings, providers) {
  const id = providerOf(settings), info = (providers || []).find((item) => item.id === id);
  const label = PROVIDER_LABELS[id], model = info?.model || "";
  if (!info) return { id, label, model, available: null, text: `Responde: ${label}` };
  return { id, label, model, available: !!info.available, detail: info.detail || "",
    text: info.available ? `Responde: ${label} · ${model}` : `${label} no disponible: ${info.detail || "sin detalle"}. Mientras tanto la IA solo entiende comandos simples.` };
}

// Tag shown on an AI message: the model that wrote it (none when the rule-based parser answered or the message is older).
export const modelTag = (message) => (message?.author_kind === "ai" && typeof message.ai_model === "string" && message.ai_model ? message.ai_model : null);
