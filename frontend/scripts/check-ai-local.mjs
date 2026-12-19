import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { choiceOptions, choiceStorageKey, initialChoice, modelTag, providerOf, providerStatus, requestedTag, PROVIDER_LABELS } from "../src/features/chat/ai-provider.js";

// --- Which provider a diagram uses ---
assert.equal(providerOf({ ai_provider: "local" }), "local");
assert.equal(providerOf({ ai_provider: "gemini" }), "gemini");
assert.equal(providerOf({}), "gemini", "older settings without the field mean Gemini");
assert.equal(providerOf(null), "gemini");
assert.deepEqual(Object.keys(PROVIDER_LABELS), ["gemini", "local", "equipo"]);
assert.equal(providerOf({ ai_provider: "equipo" }), "equipo", "the team's fine-tuned model");
assert.equal(providerOf({ ai_provider: "openai" }), "gemini", "unknown values fall back to the default");

// --- Status line from what the server reports ---
const providers = [
  { id: "gemini", model: "gemini-3.5-flash-lite", available: true, detail: "Lista" },
  { id: "local", model: "qwen2.5:3b", available: false, detail: "El servidor de IA local no responde" },
];
assert.equal(providerStatus({ ai_provider: "gemini" }, providers).text, "IA por defecto: Gemini (nube) · gemini-3.5-flash-lite");
const down = providerStatus({ ai_provider: "local" }, providers);
assert.equal(down.available, false);
assert.match(down.text, /^IA local \(Ollama\) no disponible: El servidor de IA local no responde\. Mientras tanto la IA solo entiende comandos simples\.$/);
assert.equal(providerStatus({ ai_provider: "local" }, [{ ...providers[1], available: true, detail: "Lista" }]).text, "IA por defecto: IA local (Ollama) · qwen2.5:3b");
assert.deepEqual(providerStatus({ ai_provider: "local" }, []), { id: "local", label: "IA local (Ollama)", model: "", available: null, text: "Responde: IA local (Ollama)" }, "providers not loaded yet: no false alarm");

// --- Model tag on AI messages ---
assert.equal(modelTag({ author_kind: "ai", ai_model: "IA local · qwen2.5:3b" }), "IA local · qwen2.5:3b");
assert.equal(modelTag({ author_kind: "ai", ai_model: null }), null, "the rule-based parser answered");
assert.equal(modelTag({ author_kind: "ai" }), null, "older messages have no model");
assert.equal(modelTag({ author_kind: "user", ai_model: "x" }), null, "only AI messages carry a tag");

// --- Choice per message ---
assert.equal(initialChoice(null, { ai_provider: "local" }), "local", "no choice yet: the diagram default");
assert.equal(initialChoice("gemini", { ai_provider: "local" }), "gemini", "the member's last choice wins");
assert.equal(initialChoice("otra", { ai_provider: "gemini" }), "gemini", "a corrupted stored value is ignored");
assert.equal(choiceStorageKey("abc"), "uml:ai-choice:abc");
assert.deepEqual(choiceOptions(providers).map((o) => [o.id, o.label, o.available]), [["gemini", "Integrada (Gemini)", true], ["local", "Local (Ollama) · no disponible", false], ["equipo", "Modelo propio (Gemma)", true]]);
assert.deepEqual(choiceOptions([]).map((o) => o.label), ["Integrada (Gemini)", "Local (Ollama)", "Modelo propio (Gemma)"], "unknown status: no warning");
assert.equal(initialChoice("equipo", { ai_provider: "gemini" }), "equipo");
assert.equal(requestedTag({ author_kind: "user", ai_provider: "equipo" }), "para el modelo propio");
assert.equal(requestedTag({ author_kind: "user", ai_provider: "local" }), "para IA local");
assert.equal(requestedTag({ author_kind: "user", ai_provider: "gemini" }), "para IA integrada");
assert.equal(requestedTag({ author_kind: "user", ai_provider: null }), null);
assert.equal(requestedTag({ author_kind: "ai", ai_provider: "local" }), null);

// --- Wiring ---
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const hook = read("../src/features/chat/useAiSettings.js"), settings = read("../src/features/chat/AiSettings.jsx");
assert.match(hook, /request\("\/ai\/providers"\)/);
assert.match(hook, /ai_provider: providerOf\(event\)/, "the provider follows the ai.settings event");
assert.match(settings, /type="radio" name="ai-provider"/);
assert.match(settings, /onChange\(\{ ai_provider: id \}\)/);
assert.match(read("../src/features/chat/ChatPanel.jsx"), /modelTag\(message\) && <span className="board-chat-ai-model"/);
assert.match(read("../src/pages/board-canvas.jsx"), /providers: aiSettings\.providers, onRefreshProviders: aiSettings\.refreshProviders/);
const panel = read("../src/features/chat/ChatPanel.jsx");
assert.match(panel, /aria-label="IA que responde tus pedidos"/);
assert.match(panel, /onSend\(draft\.trim\(\), replyTo\?\.id \?\? null, undefined, aiSettings \? aiChoice : null\)/, "the choice travels with the message");
assert.match(read("../src/features/chat/useDiagramChat.js"), /ai_provider: aiProvider/);
assert.doesNotMatch(read("../src/features/chat/ai-provider.js"), /from "react"|document\.|window\./, "ai-provider.js must stay pure");
console.log("Local AI checks passed.");
