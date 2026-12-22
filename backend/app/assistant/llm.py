"""Provider-agnostic LLM access for the shared team assistant. Providers only generate text; they never touch the DB."""

import asyncio
import json
import logging
import re
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Protocol

from ..config import settings

GEMINI_MODEL = "gemini-3.5-flash-lite"
logger = logging.getLogger(__name__)


class LLMError(Exception):
    pass


AI_PROVIDERS = ("gemini", "local", "equipo")  # cloud Gemini, a general model on the team's server, or the team's fine-tuned model


class LLMProvider(Protocol):
    provider: str
    label: str
    def generate(self, system: str, prompt: str, schema: dict) -> dict[str, Any]: ...


class GeminiLLM:
    provider = "gemini"

    def __init__(self, client=None, model=None, timeout_ms=None):
        try:
            from google import genai
            from google.genai import types
        except ImportError as exc:
            raise LLMError("google-genai no está instalado") from exc
        self._types = types
        self.client = client or genai.Client(api_key=settings.GEMINI_API_KEY, http_options=types.HttpOptions(timeout=timeout_ms or settings.LLM_TIMEOUT_MS))
        self.model = model or GEMINI_MODEL

    @property
    def label(self): return f"Gemini · {self.model}"

    def generate(self, system, prompt, schema):
        try:
            response = self.client.models.generate_content(model=self.model, contents=prompt, config=self._types.GenerateContentConfig(system_instruction=system, response_mime_type="application/json", response_schema=schema))
            payload = json.loads(response.text)
        except Exception as exc:  # SDK errors may carry prompts, URLs or keys: never keep their text
            logger.warning("llm_generation_failed provider=gemini exception_class=%s", type(exc).__name__)
            raise LLMError("El modelo no respondió") from exc
        if not isinstance(payload, dict): raise LLMError("Respuesta del modelo inválida")
        return payload


def json_schema(schema):
    """Gemini's schema dialect (uppercase types: OBJECT, STRING...) as standard JSON Schema, which Ollama's structured output expects."""
    if isinstance(schema, list): return [json_schema(item) for item in schema]
    if not isinstance(schema, dict): return schema
    converted = {key: json_schema(value) for key, value in schema.items() if key != "nullable"}
    if "anyOf" in schema: converted["anyOf"] = [json_schema(option) for option in schema["anyOf"]]
    if isinstance(schema.get("type"), str): converted["type"] = schema["type"].lower()
    if schema.get("nullable") and isinstance(converted.get("type"), str): converted["type"] = [converted["type"], "null"]
    return converted


def cut_reply(content):
    """The answer reached OLLAMA_MAX_TOKENS, so its JSON is incomplete: keep the text written so far. Half-written actions are dropped."""
    match = re.search(r'"reply"\s*:\s*"((?:[^"\\]|\\.)*)', content)
    if not match or not match.group(1).strip(): raise LLMError("Respuesta del modelo incompleta")
    return {"intent": "chat", "reply": json.loads(f'"{match.group(1)}"') + "… (respuesta recortada: pedime algo más puntual)", "actions": [], "endpoints": []}


def in_every_slot(call):
    """Ollama keeps what it has read per slot (one per simultaneous question): send one request to each at the same time."""
    turns = range(1, max(1, settings.OLLAMA_PARALLEL) + 1)
    with ThreadPoolExecutor(len(turns)) as pool: list(pool.map(call, turns))


class OllamaLLM:
    """The team's own model served by Ollama (https://ollama.com). It runs on hardware the team controls: a container of this stack or a
    server of theirs in the cloud (OLLAMA_URL). Prompts and diagrams never leave that server. Uses only the standard library."""
    provider = "local"

    def __init__(self, url=None, model=None, timeout_ms=None, opener=None):
        self.url = (url or settings.OLLAMA_URL).rstrip("/")
        self.model = model or settings.OLLAMA_MODEL
        self.timeout = (timeout_ms or settings.OLLAMA_TIMEOUT_MS) / 1000
        self._open = opener or urllib.request.urlopen

    @property
    def label(self): return f"IA local · {self.model}"

    def _call(self, path, body=None, timeout=None):
        request = urllib.request.Request(f"{self.url}{path}", data=json.dumps(body).encode() if body is not None else None,
                                         headers={"Content-Type": "application/json"}, method="POST" if body is not None else "GET")
        with self._open(request, timeout=timeout or self.timeout) as response:
            return json.loads(response.read())

    def generate(self, system, prompt, schema):
        body = {"model": self.model, "stream": False, "format": json_schema(schema), "options": {"temperature": 0.2, "num_ctx": settings.OLLAMA_NUM_CTX, "num_predict": settings.OLLAMA_MAX_TOKENS},
                "messages": [{"role": "system", "content": system}, {"role": "user", "content": prompt}]}
        try:
            answer = self._call("/api/chat", body)
            payload = cut_reply(answer["message"]["content"]) if answer.get("done_reason") == "length" else json.loads(answer["message"]["content"])
        except Exception as exc:  # connection refused, timeout, model not pulled, invalid JSON: same answer, no prompt text in logs
            logger.warning("llm_generation_failed provider=local exception_class=%s", type(exc).__name__)
            raise LLMError("La IA local no respondió") from exc
        if not isinstance(payload, dict): raise LLMError("Respuesta del modelo inválida")
        return payload

    def warm_up(self, system):
        """Load the model and make it read the fixed instructions, so the first question of the team does not pay for that."""
        in_every_slot(lambda turn: self._call("/api/chat", {
            "model": self.model, "stream": False, "options": {"num_ctx": settings.OLLAMA_NUM_CTX, "num_predict": 8},
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": f"{turn}: decí hola"}]}))

    def status(self):
        """(available, detail): the server answers and the configured model is downloaded."""
        try: names = {item.get("name", "") for item in self._call("/api/tags", timeout=3).get("models", [])}
        except Exception: return False, "El servidor de IA local no responde"
        wanted = self.model if ":" in self.model else f"{self.model}:latest"
        if wanted not in names and self.model not in names: return False, f"El modelo {self.model} no está descargado en el servidor de IA local"
        return True, "Lista"


_slots: dict = {}


def ollama_slot():
    """A turn at the Ollama server. It answers OLLAMA_PARALLEL questions at once; the rest wait here, in arrival order, without spending their timeout."""
    loop = asyncio.get_running_loop()
    if loop not in _slots: _slots.clear(); _slots[loop] = asyncio.Semaphore(max(1, settings.OLLAMA_PARALLEL))
    return _slots[loop]


def warm_up(attempts=20, wait=15):
    """Prepare the local models at startup (runs in its own thread). Ollama may still be starting or downloading: it retries, and without it nothing breaks."""
    from .brain import LOCAL_HINTS
    from .local_prompt import LOCAL_SYSTEM
    from .team_model import TEAM_SYSTEM_PROMPT, TeamModelLLM
    pending = [(OllamaLLM(), LOCAL_SYSTEM + LOCAL_HINTS), (TeamModelLLM(), TEAM_SYSTEM_PROMPT)]
    for _ in range(attempts):
        for item in list(pending):
            model, system = item
            try: model.warm_up(system)
            except Exception as exc: logger.info("local_ai_warm_up_pending provider=%s exception_class=%s", model.provider, type(exc).__name__)
            else: pending.remove(item)
        if not pending: return True
        time.sleep(wait)
    return False


def get_llm(provider=None) -> LLMProvider | None:
    """The diagram's provider (or the configured default), or None when it cannot be built: callers then fall back to the rule-based parser.
    A diagram set to the local AI never falls back to Gemini, so its content is not sent to a public API without the team deciding so."""
    provider = provider if provider in AI_PROVIDERS else settings.LLM_PROVIDER
    if provider == "equipo":
        from .team_model import TeamModelLLM
        return TeamModelLLM() if settings.OLLAMA_URL else None
    if provider == "local":
        return OllamaLLM() if settings.OLLAMA_URL else None
    if provider == "gemini" and settings.GEMINI_API_KEY:
        try: return GeminiLLM()
        except LLMError: return None
    return None


_status_cache = {"at": 0.0, "value": None}


def providers_status(now=None):
    """What the settings panel shows: each provider, its model and whether it can answer now (cached a few seconds)."""
    now = time.monotonic() if now is None else now
    if _status_cache["value"] is not None and now - _status_cache["at"] < 15: return _status_cache["value"]
    from .team_model import TeamModelLLM
    local_ok, local_detail = OllamaLLM().status() if settings.OLLAMA_URL else (False, "OLLAMA_URL no está configurada")
    team_ok, team_detail = TeamModelLLM().status() if settings.OLLAMA_URL else (False, "OLLAMA_URL no está configurada")
    value = [
        {"id": "gemini", "label": "Gemini (nube)", "model": GEMINI_MODEL, "available": bool(settings.GEMINI_API_KEY),
         "detail": "Lista" if settings.GEMINI_API_KEY else "Falta GEMINI_API_KEY en el servidor"},
        {"id": "local", "label": "IA local (Ollama)", "model": settings.OLLAMA_MODEL, "available": local_ok, "detail": local_detail},
        {"id": "equipo", "label": "Modelo propio (Gemma entrenado)", "model": settings.TEAM_MODEL_NAME, "available": team_ok, "detail": team_detail},
    ]
    _status_cache.update(at=now, value=value)
    return value
