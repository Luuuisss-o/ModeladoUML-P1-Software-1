import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { modelTag, providerOf, providerStatus, PROVIDER_LABELS } from "../src/features/chat/ai-provider.js";

// --- Which provider a diagram uses ---
assert.equal(providerOf({ ai_provider: "local" }), "local");
assert.equal(providerOf({ ai_provider: "gemini" }), "gemini");
assert.equal(providerOf({}), "gemini", "older settings without the field mean Gemini");
assert.equal(providerOf(null), "gemini");
assert.deepEqual(Object.keys(PROVIDER_LABELS), ["gemini", "local"]);

// --- Status line from what the server reports ---
const providers = [
  { id: "gemini", model: "gemini-3.5-flash-lite", available: true, detail: "Lista" },
  { id: "local", model: "qwen2.5:3b", available: false, detail: "El servidor de IA local no responde" },
];
assert.equal(providerStatus({ ai_provider: "gemini" }, providers).text, "Responde: Gemini (nube) · gemini-3.5-flash-lite");
const down = providerStatus({ ai_provider: "local" }, providers);
assert.equal(down.available, false);
assert.match(down.text, /^IA local \(Ollama\) no disponible: El servidor de IA local no responde\. Mientras tanto la IA solo entiende comandos simples\.$/);
assert.equal(providerStatus({ ai_provider: "local" }, [{ ...providers[1], available: true, detail: "Lista" }]).text, "Responde: IA local (Ollama) · qwen2.5:3b");
assert.deepEqual(providerStatus({ ai_provider: "local" }, []), { id: "local", label: "IA local (Ollama)", model: "", available: null, text: "Responde: IA local (Ollama)" }, "providers not loaded yet: no false alarm");

// --- Model tag on AI messages ---
assert.equal(modelTag({ author_kind: "ai", ai_model: "IA local · qwen2.5:3b" }), "IA local · qwen2.5:3b");
assert.equal(modelTag({ author_kind: "ai", ai_model: null }), null, "the rule-based parser answered");
assert.equal(modelTag({ author_kind: "ai" }), null, "older messages have no model");
assert.equal(modelTag({ author_kind: "user", ai_model: "x" }), null, "only AI messages carry a tag");

// --- Wiring ---
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const hook = read("../src/features/chat/useAiSettings.js"), settings = read("../src/features/chat/AiSettings.jsx");
assert.match(hook, /request\("\/ai\/providers"\)/);
assert.match(hook, /ai_provider: event\.ai_provider === "local" \? "local" : "gemini"/, "the provider follows the ai.settings event");
assert.match(settings, /type="radio" name="ai-provider"/);
assert.match(settings, /onChange\(\{ ai_provider: id \}\)/);
assert.match(read("../src/features/chat/ChatPanel.jsx"), /modelTag\(message\) && <span className="board-chat-ai-model"/);
assert.match(read("../src/pages/board-canvas.jsx"), /providers: aiSettings\.providers, onRefreshProviders: aiSettings\.refreshProviders/);
assert.doesNotMatch(read("../src/features/chat/ai-provider.js"), /from "react"|document\.|window\./, "ai-provider.js must stay pure");
console.log("Local AI checks passed.");
