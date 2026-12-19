// Which AI answers in a diagram: Gemini in the cloud or the team's own local model (Ollama). Pure: no React, no DOM.
export const PROVIDER_LABELS = { gemini: "Gemini (nube)", local: "IA local (Ollama)", equipo: "Modelo propio (Gemma entrenado)" };
export const PROVIDER_HELP = {
  gemini: "Modelo de Google en la nube. Necesita GEMINI_API_KEY en el servidor.",
  local: "Modelo general servido por Ollama en un servidor del equipo: el diagrama y el chat no salen de ese servidor.",
  equipo: "El modelo que el equipo entrenó (Gemma 3 1B + LoRA) como mentor e ingeniero del diagrama; corre en el servidor del equipo y en los celulares.",
};

export const isProvider = (value) => Object.prototype.hasOwnProperty.call(PROVIDER_LABELS, value);
export const providerOf = (settings) => (isProvider(settings?.ai_provider) ? settings.ai_provider : "gemini");

// The provider of the diagram with what the server says about it (model, whether it can answer now).
export function providerStatus(settings, providers) {
  const id = providerOf(settings), info = (providers || []).find((item) => item.id === id);
  const label = PROVIDER_LABELS[id], model = info?.model || "";
  if (!info) return { id, label, model, available: null, text: `Responde: ${label}` };
  return { id, label, model, available: !!info.available, detail: info.detail || "",
    text: info.available ? `IA por defecto: ${label} · ${model}` : `${label} no disponible: ${info.detail || "sin detalle"}. Mientras tanto la IA solo entiende comandos simples.` };
}

// ---- choice per message: each member picks, next to "Enviar", which AI answers the request they send ----
export const CHOICE_LABELS = { gemini: "Integrada (Gemini)", local: "Local (Ollama)", equipo: "Modelo propio (Gemma)" };
const REQUESTED = { gemini: "para IA integrada", local: "para IA local", equipo: "para el modelo propio" };
export const choiceStorageKey = (diagramId) => `uml:ai-choice:${diagramId}`;

// The member's last choice for this diagram, or the diagram's default while they have not chosen.
export const initialChoice = (stored, settings) => (isProvider(stored) ? stored : providerOf(settings));

// Options for the selector, marking the ones the server says cannot answer now (they stay selectable: the server may come back).
export const choiceOptions = (providers) => Object.keys(CHOICE_LABELS).map((id) => {
  const info = (providers || []).find((item) => item.id === id), down = info ? !info.available : false;
  return { id, label: `${CHOICE_LABELS[id]}${down ? " · no disponible" : ""}`, available: !down, title: info ? `${info.model} · ${info.available ? "lista" : info.detail}` : "" };
});

// Tag on a member's message saying which AI they asked (only messages that invoked the AI carry it).
export const requestedTag = (message) => (message?.author_kind === "user" && isProvider(message.ai_provider) ? REQUESTED[message.ai_provider] : null);

// Tag shown on an AI message: the model that wrote it (none when the rule-based parser answered or the message is older).
export const modelTag = (message) => (message?.author_kind === "ai" && typeof message.ai_model === "string" && message.ai_model ? message.ai_model : null);
