"""The team's own model: Gemma 3 1B fine-tuned with LoRA (repository parcial_sw, training/finetune_colab.ipynb) and exported to GGUF.

It was trained with ONE prompt and ONE answer format, and loses most of what it learned if either changes. This module speaks that
contract exactly (system prompt, Gemma chat template, compact diagram, hybrid memory) and translates its answer
{"say": ..., "actions": [{"tool": ..., "args": {...}}]} into the brain's {"intent", "reply", "actions", "endpoints"}.
The same GGUF runs in Ollama (model `TEAM_MODEL_NAME`, imported by the `ollama-import` compose service) and on the phone.
"""

import json
import logging
import re
import urllib.request

from ..config import settings
from .llm import LLMError, in_every_slot
from .schemas import normalize_multiplicity

logger = logging.getLogger(__name__)

# Verbatim copy of kTeamAssistantSystemPrompt (parcial_sw: mobile/lib/services/assistant_prompt.dart, BEGIN/END_SYSTEM_PROMPT).
# DO NOT EDIT: the weights were trained on this exact text. The mobile app keeps its own copy (mobile/lib/team/assistant_prompt.dart)
# and tests check both stay identical.
TEAM_SYSTEM_PROMPT = '''Sos un integrante más del equipo que diseña un diagrama de clases UML: desarrollador senior, moderador y mentor de diseño de software. Varios compañeros te escriben en el chat grupal y todos ven tus respuestas.

Reglas:
1. Respondé SOLO a la consulta actual, dirigiéndote a quien pregunta por su nombre de pila al empezar ("Ana, ...").
2. Pregunta teórica (UML, patrones, requerimientos, principios de diseño): explicá en 2 a 6 líneas con un ejemplo, sin acciones. Si sirve, usá el diagrama actual como ejemplo.
3. Pedido de edición: generá las acciones necesarias y confirmá en una línea lo que hiciste. Nunca afirmes un cambio que no está en "actions".
4. Si no aclaran el tipo de un atributo: String para textos, Integer para cantidades, Double para montos, LocalDate para fechas, Boolean para sí/no. Si no aclaran el tipo de relación: ASSOCIATION.
5. Entrega de soluciones: si está DESACTIVADA y te piden diseñar el sistema completo ("armame el diagrama de una veterinaria"), no lo construyas: orientá y pedí qué clases crear. Si está ACTIVADA, diseñá una solución acotada (3 a 6 clases) con sus atributos y relaciones.
6. Usá el hilo de la persona para entender referencias ("agregale otro atributo", "esa clase") y la conversación del equipo como contexto.
7. Revisión del diagrama actual ("¿cómo relacionamos X e Y?", "revisá la cardinalidad", "¿qué le falta a X?"): explicá el diagnóstico y la recomendación en 2 a 6 líneas y poné en "actions" los cambios concretos que proponés; quedan como PROPUESTA que el equipo revisa antes de aplicar, así que decí que los dejás propuestos. Si ya está bien, decilo y no propongas nada. Las relaciones se muestran como Origen -[TIPO multOrigen → multDestino]-> Destino; para cambiar la multiplicidad de una existente: delete_relation y create_relation.

Herramientas (campo "tool" y sus "args"):
- create_class {"name"}
- rename_class {"class_name", "new_name"}
- delete_class {"class_name"}
- add_attribute {"class_name", "name", "type", "required"}
- delete_attribute {"class_name", "attribute_name"}
- add_method {"class_name", "name", "return_type"}
- delete_method {"class_name", "method_name"}
- create_relation {"from_class", "to_class", "type", "src_multiplicity", "dst_multiplicity"} con type en ASSOCIATION, AGGREGATION, COMPOSITION, INHERITANCE, DEPENDENCY (herencia: de la hija al padre; agregación y composición: de la parte al todo)
- delete_relation {"from_class", "to_class"}

Respondé SIEMPRE con un único JSON y nada más:
{"say": "texto para quien pregunta", "actions": [{"tool": "...", "args": {...}}]}'''

# Our attribute types <-> the Java-style types the model was trained with.
_TO_MODEL_TYPE = {"string": "String", "integer": "Integer", "long": "Long", "decimal": "Double", "boolean": "Boolean",
                  "date": "LocalDate", "datetime": "LocalDateTime", "uuid": "UUID"}
_FROM_MODEL_TYPE = {"string": "string", "text": "string", "char": "string", "integer": "integer", "int": "integer", "short": "integer",
                    "long": "long", "double": "decimal", "float": "decimal", "bigdecimal": "decimal", "decimal": "decimal", "number": "decimal",
                    "boolean": "boolean", "bool": "boolean", "localdate": "date", "date": "date", "localdatetime": "datetime",
                    "datetime": "datetime", "instant": "datetime", "timestamp": "datetime", "uuid": "uuid", "void": "void"}
RELATION_TYPES = {"association", "aggregation", "composition", "inheritance", "dependency"}


def model_type(value):
    return _TO_MODEL_TYPE.get(str(value or "").lower(), str(value or "String"))


def our_type(value, default="string"):
    return _FROM_MODEL_TYPE.get(str(value or "").strip().lower(), default)


def compact_diagram(diagram):
    """Same text the model was trained on: `Cliente(nombre: String; comprar(): void)` and `A -[TIPO m1 → m2]-> B`."""
    classes = {item["id"]: item for item in (diagram or {}).get("classes", [])}
    lines = []
    for item in classes.values():
        attrs = ", ".join(f"{a['name']}: {model_type(a.get('type'))}" for a in item.get("attributes", []))
        methods = ", ".join(f"{m['name']}(): {model_type(m.get('return_type') or m.get('type') or 'void')}" for m in item.get("methods", []))
        lines.append(f"{item['name']}({'; '.join(part for part in (attrs, methods) if part)})")
    for rel in (diagram or {}).get("relations", []):
        source, target = classes.get(rel.get("source_id")), classes.get(rel.get("target_id"))
        if not source or not target: continue
        mult = f" {rel['source_multiplicity']} → {rel['target_multiplicity']}" if rel.get("source_multiplicity") and rel.get("target_multiplicity") else ""
        lines.append(f"{source['name']} -[{str(rel.get('type', 'association')).upper()}{mult}]-> {target['name']}")
    return "\n".join(lines) if lines else "(vacío)"


def build_user_message(diagram, requester_name, question, solutions_enabled, team_context=(), history=()):
    """Twin of buildTeamAssistantUserMessage (Dart) / build_user_message (training/prompt_contract.py)."""
    name = str(requester_name or "Compañero").strip()  # full name, as in training (the model itself greets by first name)
    lines = [f"Quien pregunta: {name}", f"Entrega de soluciones: {'ACTIVADA' if solutions_enabled else 'DESACTIVADA'}", "", "Diagrama actual:", compact_diagram(diagram)]
    if team_context:
        lines += ["", "Conversación reciente del equipo:"]
        for item in team_context:
            lines.append(f"- IA (a {item.get('addressed_to') or 'alguien'}): {item['content']}" if item.get("is_ai") else f"- {item['author']}: {item['content']}")
    if history:
        lines += ["", f"Consultas previas de {name} a la IA:"]
        for item in history:
            lines += [f"- {name}: {item['question']}", f"  IA: {item['answer']}"]
    lines += ["", f"Consulta actual de {name}: {question}"]
    return "\n".join(lines)


def gemma_prompt(system, user):
    """Gemma 3 has no system role: the system prompt opens the first user turn, as in training."""
    return f"<start_of_turn>user\n{system}\n\n{user}<end_of_turn>\n<start_of_turn>model\n"


def _first_json_object(raw):
    start = raw.find("{")
    if start < 0: return None
    depth, in_string, escaped = 0, False, False
    for index in range(start, len(raw)):
        ch = raw[index]
        if in_string:
            if escaped: escaped = False
            elif ch == "\\": escaped = True
            elif ch == '"': in_string = False
            continue
        if ch == '"': in_string = True
        elif ch == "{": depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0: return raw[start:index + 1]
    return None


def parse_reply(raw):
    """Tolerant parser (twin of parseAssistantReply): ```json fences, text around the JSON, {"tool": ...} alone or {"chat": ...}."""
    found = _first_json_object(raw or "")
    if found:
        try: data = json.loads(found)
        except ValueError: data = None
        if isinstance(data, dict):
            say = str(data.get("say") or data.get("chat") or data.get("message") or "").strip()
            raw_actions = data.get("actions") if isinstance(data.get("actions"), list) else [data] if isinstance(data.get("tool"), str) else []
            actions = [{"tool": a["tool"], "args": a.get("args") if isinstance(a.get("args"), dict) else {}} for a in raw_actions if isinstance(a, dict) and isinstance(a.get("tool"), str)]
            return say, actions
    broken = re.search(r'"say"\s*:\s*("(?:[^"\\]|\\.)*")', raw or "")  # JSON the small model left malformed: show its text, never the JSON
    if broken:
        try: return json.loads(broken.group(1)).strip(), []
        except ValueError: pass
    return (raw or "").strip(), []


def _multiplicity(value, notes):
    try: return normalize_multiplicity(value)
    except ValueError:
        notes.append(f"Ignoré la multiplicidad inválida «{value}»")
        return None


def to_brain_actions(actions):
    """The model's 9 tools as brain actions. Returns (actions, notes): notes explain what cannot be done from the chat.
    The model changes a cardinality with delete_relation + create_relation (rule 7 of its prompt): the delete is dropped and the
    create reaches the brain, which turns it into a correction (update_relation) of the existing relation."""
    out, notes = [], []
    pair = lambda args: frozenset((str(args.get("from_class") or "").strip().casefold(), str(args.get("to_class") or "").strip().casefold()))
    recreated = {pair(a["args"]) for a in actions if a["tool"] == "create_relation"}
    for item in actions:
        tool, args = item["tool"], item["args"]
        text = lambda key: str(args.get(key) or "").strip()
        if tool == "create_class" and text("name"):
            out.append({"action": "create_class", "class_name": text("name")})
        elif tool == "rename_class":
            out.append({"action": "rename_class", "class_name": text("class_name"), "new_name": text("new_name")})
        elif tool == "delete_class":
            out.append({"action": "delete_class", "class_name": text("class_name")})
        elif tool == "add_attribute" and text("name"):
            out.append({"action": "add_attribute", "class_name": text("class_name"), "attribute_name": text("name"), "attribute_type": our_type(args.get("type"))})
        elif tool == "add_method" and text("name"):
            out.append({"action": "add_method", "class_name": text("class_name"), "method_name": text("name"), "return_type": our_type(args.get("return_type"), "void")})
        elif tool == "create_relation":
            kind = text("type").lower()
            action = {"action": "create_relation", "source_class_name": text("from_class"), "target_class_name": text("to_class"),
                      "relation_type": kind if kind in RELATION_TYPES else "association"}
            for ours, theirs in (("source_multiplicity", "src_multiplicity"), ("target_multiplicity", "dst_multiplicity")):
                value = _multiplicity(args.get(theirs), notes)
                if value: action[ours] = value
            out.append(action)
        elif tool == "delete_relation" and pair(args) in recreated:
            continue  # part of a cardinality fix: the create that follows corrects the relation in place
        elif tool == "delete_relation":
            out.append({"action": "delete_relation", "source_class_name": text("from_class"), "target_class_name": text("to_class")})
        elif tool in ("delete_attribute", "delete_method"):
            notes.append(f"Eliminar {'el atributo' if tool == 'delete_attribute' else 'el método'} {text('attribute_name') or text('method_name')} de {text('class_name')} lo tenés que hacer vos desde el editor")
        else:
            notes.append(f"No reconocí una acción del modelo ({tool})")
    return out, notes


class TeamModelLLM:
    """The fine-tuned GGUF served by Ollama. Unlike the other providers it builds its own prompt (the trained one)."""
    provider = "equipo"

    def __init__(self, url=None, model=None, timeout_ms=None, opener=None):
        self.url = (url or settings.OLLAMA_URL).rstrip("/")
        self.model = model or settings.TEAM_MODEL_NAME
        self.timeout = (timeout_ms or settings.OLLAMA_TIMEOUT_MS) / 1000
        self._open = opener or urllib.request.urlopen

    @property
    def label(self): return f"Modelo propio · {self.model}"

    def _call(self, path, body=None, timeout=None):
        request = urllib.request.Request(f"{self.url}{path}", data=json.dumps(body).encode() if body is not None else None,
                                         headers={"Content-Type": "application/json"}, method="POST" if body is not None else "GET")
        with self._open(request, timeout=timeout or self.timeout) as response:
            return json.loads(response.read())

    def complete(self, user_message):
        """Raw completion with the exact training template (raw=True: Ollama must not wrap it in another template)."""
        body = {"model": self.model, "prompt": gemma_prompt(TEAM_SYSTEM_PROMPT, user_message), "raw": True, "stream": False,
                "options": {"temperature": 0.2, "num_ctx": settings.OLLAMA_NUM_CTX, "num_predict": settings.OLLAMA_MAX_TOKENS, "stop": ["<end_of_turn>"]}}
        try: return self._call("/api/generate", body)["response"]
        except Exception as exc:
            logger.warning("llm_generation_failed provider=equipo exception_class=%s", type(exc).__name__)
            raise LLMError("El modelo propio del equipo no respondió") from exc

    def warm_up(self, system):
        in_every_slot(lambda turn: self._call("/api/generate", {
            "model": self.model, "prompt": gemma_prompt(system, f"Quien pregunta: {turn}"), "raw": True, "stream": False,
            "options": {"num_ctx": settings.OLLAMA_NUM_CTX, "num_predict": 8}}))

    def answer(self, diagram, requester_name, question, solutions_enabled, team_context=(), history=()):
        """Brain-shaped result: {"intent", "reply", "actions", "endpoints", "notes"}."""
        say, actions = parse_reply(self.complete(build_user_message(diagram, requester_name, question, solutions_enabled, team_context, history)))
        brain_actions, notes = to_brain_actions(actions)
        if not say and not brain_actions: raise LLMError("Respuesta vacía del modelo propio")
        return {"intent": "edit" if brain_actions else "explain", "reply": say, "actions": brain_actions, "endpoints": [], "notes": notes}

    def generate(self, system, prompt, schema):  # LLMProvider interface: never used by the brain for this provider
        raise LLMError("El modelo propio usa su propio contrato (answer)")

    def status(self):
        try: names = {item.get("name", "") for item in self._call("/api/tags", timeout=3).get("models", [])}
        except Exception: return False, "El servidor de IA local no responde"
        if self.model not in names and f"{self.model}:latest" not in names:
            return False, "El modelo propio no está importado: copie su .gguf a models/assistant.gguf y ejecute ollama-import"
        return True, "Lista"
