// Contract of the team's fine-tuned model (Gemma 3 1B + LoRA, repository parcial_sw:
// training/finetune_colab.ipynb). The weights were trained with THIS system prompt and THIS message
// layout: if either changes, the model loses most of what it learned. The backend speaks the same
// contract in backend/app/assistant/team_model.py; test/team_test.dart checks both copies match.
//
// Output: one JSON object, nothing around it:
//   {"say": "Ana, ...", "actions": [{"tool": "create_class", "args": {...}}, ...]}

import 'dart:convert';

// BEGIN_SYSTEM_PROMPT
const String kTeamAssistantSystemPrompt = '''Sos un integrante más del equipo que diseña un diagrama de clases UML: desarrollador senior, moderador y mentor de diseño de software. Varios compañeros te escriben en el chat grupal y todos ven tus respuestas.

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
{"say": "texto para quien pregunta", "actions": [{"tool": "...", "args": {...}}]}''';
// END_SYSTEM_PROMPT

const _toModelType = {
  'string': 'String', 'integer': 'Integer', 'long': 'Long', 'decimal': 'Double',
  'boolean': 'Boolean', 'date': 'LocalDate', 'datetime': 'LocalDateTime', 'uuid': 'UUID',
};
const _fromModelType = {
  'string': 'string', 'text': 'string', 'char': 'string', 'integer': 'integer', 'int': 'integer',
  'short': 'integer', 'long': 'long', 'double': 'decimal', 'float': 'decimal', 'bigdecimal': 'decimal',
  'decimal': 'decimal', 'number': 'decimal', 'boolean': 'boolean', 'bool': 'boolean',
  'localdate': 'date', 'date': 'date', 'localdatetime': 'datetime', 'datetime': 'datetime',
  'instant': 'datetime', 'timestamp': 'datetime', 'uuid': 'uuid', 'void': 'void',
};
const relationTypes = {'association', 'aggregation', 'composition', 'inheritance', 'dependency'};

String modelType(Object? value) => _toModelType[(value ?? '').toString().toLowerCase()] ?? (value ?? 'String').toString();
String ourType(Object? value, [String fallback = 'string']) => _fromModelType[(value ?? '').toString().trim().toLowerCase()] ?? fallback;

/// The diagram as the model saw it in training: `Cliente(nombre: String; comprar(): void)` and
/// `Cliente -[ASSOCIATION 1 → 0..*]-> Pedido`, from the JSON of GET /diagrams/{id}.
String compactDiagram(Map<String, dynamic> diagram) {
  final classes = <String, Map<String, dynamic>>{
    for (final c in (diagram['classes'] as List? ?? const [])) (c as Map)['id'] as String: c.cast<String, dynamic>(),
  };
  final lines = <String>[];
  for (final c in classes.values) {
    final attrs = [for (final a in (c['attributes'] as List? ?? const [])) '${a['name']}: ${modelType(a['type'])}'].join(', ');
    final methods = [for (final m in (c['methods'] as List? ?? const [])) '${m['name']}(): ${modelType(m['type'] ?? m['return_type'] ?? 'void')}'].join(', ');
    lines.add('${c['name']}(${[attrs, methods].where((p) => p.isNotEmpty).join('; ')})');
  }
  for (final r in (diagram['relations'] as List? ?? const [])) {
    final source = classes[r['source_id']], target = classes[r['target_id']];
    if (source == null || target == null) continue;
    final mult = r['source_multiplicity'] != null && r['target_multiplicity'] != null ? ' ${r['source_multiplicity']} → ${r['target_multiplicity']}' : '';
    lines.add('${source['name']} -[${(r['type'] ?? 'association').toString().toUpperCase()}$mult]-> ${target['name']}');
  }
  return lines.isEmpty ? '(vacío)' : lines.join('\n');
}

/// One previous question of this person to the AI, with its answer (hybrid memory).
class AssistantTurn {
  final String question;
  final String answer;
  const AssistantTurn(this.question, this.answer);
}

/// Twin of buildTeamAssistantUserMessage (parcial_sw) and build_user_message (team_model.py).
String buildTeamAssistantUserMessage({
  required Map<String, dynamic> diagram,
  required String requesterName,
  required String question,
  required bool solutionsEnabled,
  List<AssistantTurn> history = const [],
}) {
  final name = requesterName.trim().isEmpty ? 'Compañero' : requesterName.trim();
  final b = StringBuffer()
    ..writeln('Quien pregunta: $name')
    ..writeln('Entrega de soluciones: ${solutionsEnabled ? 'ACTIVADA' : 'DESACTIVADA'}')
    ..writeln()
    ..writeln('Diagrama actual:')
    ..writeln(compactDiagram(diagram));
  if (history.isNotEmpty) {
    b
      ..writeln()
      ..writeln('Consultas previas de $name a la IA:');
    for (final h in history) {
      b
        ..writeln('- $name: ${h.question}')
        ..writeln('  IA: ${h.answer}');
    }
  }
  b
    ..writeln()
    ..write('Consulta actual de $name: $question');
  return b.toString();
}

/// Gemma 3 has no system role: the system prompt opens the user turn. The engine wraps this text in
/// `<start_of_turn>user ... <end_of_turn><start_of_turn>model`, which is exactly the training format.
String teamUserTurn(String userMessage) => '$kTeamAssistantSystemPrompt\n\n$userMessage';

class AssistantAction {
  final String tool;
  final Map<String, dynamic> args;
  const AssistantAction(this.tool, this.args);

  String arg(String key) => (args[key] ?? '').toString().trim();

  /// Changes the phone does not apply from the AI (same rule as the web): the person does them in the editor.
  bool get destructive => const {'rename_class', 'delete_class', 'delete_attribute', 'delete_method', 'delete_relation'}.contains(tool);

  String get description => switch (tool) {
        'create_class' => 'Crear la clase ${arg('name')}',
        'add_attribute' => 'Agregar ${arg('name')}: ${ourType(args['type'])} a ${arg('class_name')}',
        'add_method' => 'Agregar ${arg('name')}(): ${ourType(args['return_type'], 'void')} a ${arg('class_name')}',
        'create_relation' => 'Relacionar ${arg('from_class')} → ${arg('to_class')} (${arg('type').toLowerCase().isEmpty ? 'association' : arg('type').toLowerCase()}${arg('src_multiplicity').isNotEmpty || arg('dst_multiplicity').isNotEmpty ? ' ${arg('src_multiplicity').isEmpty ? '—' : arg('src_multiplicity')} → ${arg('dst_multiplicity').isEmpty ? '—' : arg('dst_multiplicity')}' : ''})',
        'rename_class' => 'Renombrar ${arg('class_name')} a ${arg('new_name')}',
        'delete_class' => 'Eliminar la clase ${arg('class_name')}',
        'delete_attribute' => 'Eliminar el atributo ${arg('attribute_name')} de ${arg('class_name')}',
        'delete_method' => 'Eliminar el método ${arg('method_name')} de ${arg('class_name')}',
        'delete_relation' => 'Eliminar la relación ${arg('from_class')} → ${arg('to_class')}',
        _ => 'Acción desconocida ($tool)',
      };
}

class AssistantReply {
  final String say;
  final List<AssistantAction> actions;
  const AssistantReply(this.say, this.actions);
}

/// Tolerant parser: a small model may wrap the JSON in ```json, add text around it or answer with
/// an older shape ({"tool": ...} alone, {"chat": ...}). Without valid JSON the whole text is the answer.
AssistantReply parseAssistantReply(String raw) {
  final jsonText = _firstJsonObject(raw);
  if (jsonText != null) {
    try {
      final data = jsonDecode(jsonText);
      if (data is Map<String, dynamic>) {
        final say = (data['say'] ?? data['chat'] ?? data['message'] ?? '').toString().trim();
        final rawActions = data['actions'] is List ? data['actions'] as List : data['tool'] is String ? [data] : const [];
        return AssistantReply(say, [
          for (final a in rawActions)
            if (a is Map && a['tool'] is String) AssistantAction(a['tool'] as String, (a['args'] as Map?)?.cast<String, dynamic>() ?? {}),
        ]);
      }
    } on FormatException {
      // falls back to plain text
    }
  }
  return AssistantReply(raw.trim(), const []);
}

String? _firstJsonObject(String raw) {
  final start = raw.indexOf('{');
  if (start == -1) return null;
  var depth = 0;
  var inString = false;
  var escaped = false;
  for (var i = start; i < raw.length; i++) {
    final ch = raw[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch == r'\') {
        escaped = true;
      } else if (ch == '"') {
        inString = false;
      }
      continue;
    }
    if (ch == '"') inString = true;
    if (ch == '{') depth++;
    if (ch == '}') {
      depth--;
      if (depth == 0) return raw.substring(start, i + 1);
    }
  }
  return null;
}
