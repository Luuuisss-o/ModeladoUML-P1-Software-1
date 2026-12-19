import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:universal_uap_client/team/assistant_prompt.dart';
import 'package:universal_uap_client/team/platform_api.dart';
import 'package:universal_uap_client/team/tool_runner.dart';

const p = '11111111-0000-4000-8000-000000000001', c = '11111111-0000-4000-8000-000000000002';

// Reference case of the training repository (parcial_sw: training/fixtures/context_example), in the
// shape GET /diagrams/{id} returns. The phone has no team conversation, so that block is absent.
final fixtureDiagram = <String, dynamic>{
  'classes': [
    {'id': p, 'name': 'Persona', 'attributes': [{'id': 'a1', 'name': 'nombre', 'type': 'string'}, {'id': 'a2', 'name': 'fechaNacimiento', 'type': 'date'}], 'methods': [{'id': 'm1', 'name': 'saludar', 'type': 'void'}]},
    {'id': c, 'name': 'Curso', 'attributes': [], 'methods': []},
  ],
  'relations': [
    {'id': 'r1', 'source_id': p, 'target_id': c, 'type': 'association'},
    {'id': 'r2', 'source_id': c, 'target_id': p, 'type': 'aggregation', 'source_multiplicity': '1', 'target_multiplicity': '0..*'},
  ],
};

void main() {
  group('contract of the fine-tuned model', () {
    test('the system prompt is the same text the backend (and the training) uses', () {
      final backend = File('../backend/app/assistant/team_model.py').readAsStringSync();
      final start = backend.indexOf("TEAM_SYSTEM_PROMPT = '''") + "TEAM_SYSTEM_PROMPT = '''".length;
      expect(backend.substring(start, backend.indexOf("'''", start)), kTeamAssistantSystemPrompt);
    });

    test('the user message matches the training fixture byte for byte', () {
      final message = buildTeamAssistantUserMessage(
        diagram: fixtureDiagram, requesterName: 'Bruno Díaz', question: 'agregale un atributo derivado edad', solutionsEnabled: false,
        history: const [AssistantTurn('qué es un atributo derivado?', 'Bruno, es un atributo que se calcula a partir de otros.')],
      );
      expect(message, '''Quien pregunta: Bruno Díaz
Entrega de soluciones: DESACTIVADA

Diagrama actual:
Persona(nombre: String, fechaNacimiento: LocalDate; saludar(): void)
Curso()
Persona -[ASSOCIATION]-> Curso
Curso -[AGGREGATION 1 → 0..*]-> Persona

Consultas previas de Bruno Díaz a la IA:
- Bruno Díaz: qué es un atributo derivado?
  IA: Bruno, es un atributo que se calcula a partir de otros.

Consulta actual de Bruno Díaz: agregale un atributo derivado edad''');
    });

    test('the user turn starts with the system prompt, as in the Gemma template of training', () {
      expect(teamUserTurn('X'), '$kTeamAssistantSystemPrompt\n\nX');
      expect(compactDiagram(const {}), '(vacío)');
    });
  });

  group('tolerant parser', () {
    test('plain, fenced, loose tool and old chat shapes', () {
      expect(parseAssistantReply('{"say": "Ana, listo.", "actions": [{"tool": "create_class", "args": {"name": "Pago"}}]}').actions.single.arg('name'), 'Pago');
      expect(parseAssistantReply('```json\n{"say": "Ana, ok", "actions": []}\n```').say, 'Ana, ok');
      expect(parseAssistantReply('Claro: {"tool": "create_class", "args": {"name": "X"}} listo').actions.single.tool, 'create_class');
      expect(parseAssistantReply('{"chat": "hola"}').say, 'hola');
      expect(parseAssistantReply('texto sin json').say, 'texto sin json');
      expect(parseAssistantReply('{"say": "con } adentro", "actions": []}').say, 'con } adentro');
    });

    test('types go from the Java style of training to this project and back', () {
      expect([for (final t in ['Double', 'LocalDate', 'Integer', 'BigDecimal', 'LocalDateTime', 'raro']) ourType(t)], ['decimal', 'date', 'integer', 'decimal', 'datetime', 'string']);
      expect(modelType('decimal'), 'Double');
      expect(const AssistantAction('delete_class', {}).destructive, isTrue);
      expect(const AssistantAction('add_attribute', {'class_name': 'Pago', 'name': 'monto', 'type': 'Double'}).description, 'Agregar monto: decimal a Pago');
    });
  });

  group('applying confirmed changes', () {
    test('creates, adds and relates through the platform routes; never applies destructive ones', () async {
      final calls = <String>[];
      final api = PlatformApi(baseUrl: 'http://server:8000/', token: 't', client: MockClient((request) async {
        calls.add('${request.method} ${request.url.path} ${request.body}');
        expect(request.headers['Authorization'], 'Bearer t');
        if (request.url.path.endsWith('/classes') && request.method == 'POST') return http.Response(jsonEncode({'id': 'new-pago'}), 200);
        return http.Response('{}', 200);
      }));
      final outcomes = await DiagramToolRunner(api, 'd1').run(const [
        AssistantAction('create_class', {'name': 'Pago'}),
        AssistantAction('add_attribute', {'class_name': 'pago', 'name': 'monto', 'type': 'Double'}),
        AssistantAction('add_method', {'class_name': 'Persona', 'name': 'edad', 'return_type': 'Integer'}),
        AssistantAction('create_relation', {'from_class': 'Pago', 'to_class': 'Persona', 'type': 'COMPOSITION', 'src_multiplicity': '0..*', 'dst_multiplicity': '1'}),
        AssistantAction('create_class', {'name': 'Curso'}),
        AssistantAction('add_attribute', {'class_name': 'Inexistente', 'name': 'x'}),
        AssistantAction('delete_class', {'class_name': 'Curso'}),
      ], fixtureDiagram);
      expect(calls, [
        'POST /diagrams/d1/classes {"name":"Pago","x":600,"y":80}',
        'POST /classes/new-pago/attributes {"name":"monto","type":"decimal"}',
        'POST /classes/$p/methods {"name":"edad","type":"integer"}',
        'POST /diagrams/d1/relations {"source_id":"new-pago","target_id":"$p","type":"composition","source_multiplicity":"0..*","target_multiplicity":"1"}',
      ]);
      expect([for (final o in outcomes) o.done], [true, true, true, true, false, false, false]);
      expect(outcomes[4].message, 'Ya existe la clase Curso');
      expect(outcomes[5].message, contains('no existe la clase Inexistente'));
      expect(outcomes[6].message, 'Eliminar o renombrar lo hacés vos desde el editor');
    });

    test('an existing relation is corrected in place with its multiplicities, never duplicated', () async {
      final calls = <String>[];
      final api = PlatformApi(baseUrl: 'http://server:8000', token: 't', client: MockClient((request) async {
        calls.add('${request.method} ${request.url.path} ${request.body}');
        return http.Response('{}', 200);
      }));
      final outcomes = await DiagramToolRunner(api, 'd1').run(const [
        AssistantAction('delete_relation', {'from_class': 'Persona', 'to_class': 'Curso'}),
        AssistantAction('create_relation', {'from_class': 'Persona', 'to_class': 'Curso', 'type': 'ASSOCIATION', 'src_multiplicity': '1..N', 'dst_multiplicity': '0..*'}),
      ], {'classes': fixtureDiagram['classes'], 'relations': [(fixtureDiagram['relations'] as List).first]});
      expect(calls, ['PATCH /relations/r1 {"type":"association","source_multiplicity":"1..*","target_multiplicity":"0..*"}']);
      expect([for (final o in outcomes) o.done], [true, true], reason: 'the delete is part of the fix, not a refusal');

      calls.clear();
      final reversed = await DiagramToolRunner(api, 'd1').run(const [
        AssistantAction('create_relation', {'from_class': 'Curso', 'to_class': 'Persona', 'type': 'ASSOCIATION', 'src_multiplicity': '0..*', 'dst_multiplicity': '1'}),
        AssistantAction('create_relation', {'from_class': 'Curso', 'to_class': 'Persona', 'type': 'COMPOSITION', 'src_multiplicity': '0..*', 'dst_multiplicity': '1'}),
      ], {'classes': fixtureDiagram['classes'], 'relations': [(fixtureDiagram['relations'] as List).first]});
      expect(calls, ['PATCH /relations/r1 {"type":"association","source_multiplicity":"1","target_multiplicity":"0..*"}'], reason: 'same association from the other end: multiplicities swapped');
      expect(reversed[1].done, isFalse);
      expect(reversed[1].message, contains('sentido contrario'));
    });

    test('multiplicities are normalized like the backend does', () {
      expect([for (final m in ['N', '1..n', '0..N', ' 2 .. 5 ', '5..2', 'abc', '']) normalizeMultiplicity(m)], ['*', '1..*', '0..*', '2..5', null, null, null]);
    });

    test('server errors become readable Spanish messages', () {
      expect(errorMessage(403, '{"detail": "Su acceso es de solo lectura"}'), 'Su acceso es de solo lectura');
      expect(errorMessage(422, '{"detail": [{"msg": "Value error, El título no puede estar vacío"}]}'), 'El título no puede estar vacío');
      expect(errorMessage(401, 'x'), 'La sesión expiró. Iniciá sesión nuevamente.');
    });
  });
}
