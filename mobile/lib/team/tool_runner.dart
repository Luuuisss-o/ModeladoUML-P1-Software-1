// Applies the actions of the on-device model to the diagram through the platform API, after the
// person confirmed them in the app. Class names are resolved against the current diagram (case and
// accents tolerated); a class created earlier in the same batch can be used by later actions.

import 'assistant_prompt.dart';
import 'platform_api.dart';

String normalizeName(String value) => value
    .trim()
    .toLowerCase()
    .replaceAll(RegExp('[áàä]'), 'a')
    .replaceAll(RegExp('[éèë]'), 'e')
    .replaceAll(RegExp('[íìï]'), 'i')
    .replaceAll(RegExp('[óòö]'), 'o')
    .replaceAll(RegExp('[úùü]'), 'u');

class ActionOutcome {
  final AssistantAction action;
  final bool done;
  final String message;
  const ActionOutcome(this.action, this.done, this.message);
}

/// UML multiplicity as the editor stores it, or null if absent/invalid ("N" -> "*", "1..n" -> "1..*").
/// Same rules as normalize_multiplicity in backend/app/assistant/schemas.py.
String? normalizeMultiplicity(String? value) {
  if (value == null || value.trim().isEmpty) return null;
  var text = value.replaceAll(RegExp(r'\s+'), '').toLowerCase().replaceAll('…', '..');
  text = const {'n': '*', 'm': '*', 'many': '*', 'muchos': '*', 'varios': '*', '0..n': '0..*', '1..n': '1..*', '0..m': '0..*', '1..m': '1..*', 'uno': '1'}[text] ?? text;
  final match = RegExp(r'^(\d+|\*)(\.\.(\d+|\*))?$').firstMatch(text);
  if (match == null) return null;
  final low = match.group(1)!, high = match.group(3);
  if (low == '*' && high != null) return null;
  if (high != null && high != '*' && int.parse(low) > int.parse(high)) return null;
  return text;
}

const _directional = {'aggregation', 'composition', 'inheritance', 'dependency'};

class DiagramToolRunner {
  DiagramToolRunner(this.api, this.diagramId);
  final PlatformApi api;
  final String diagramId;

  /// Runs the actions in order and reports each one. Never throws for a single failed action.
  Future<List<ActionOutcome>> run(List<AssistantAction> actions, Map<String, dynamic> diagram) async {
    final ids = <String, String>{
      for (final c in (diagram['classes'] as List? ?? const [])) normalizeName((c as Map)['name'] as String): c['id'] as String,
    };
    var placed = ids.length; // new classes go on a grid after the existing ones, 5 per row
    final relations = [for (final r in (diagram['relations'] as List? ?? const [])) (r as Map).cast<String, dynamic>()];
    // The model fixes a cardinality with delete_relation + create_relation: the pair is corrected in place, never duplicated.
    Set<String> pairOf(AssistantAction a) => {normalizeName(a.arg('from_class')), normalizeName(a.arg('to_class'))};
    final recreated = [for (final a in actions) if (a.tool == 'create_relation') pairOf(a)];
    final outcomes = <ActionOutcome>[];
    for (final action in actions) {
      String? classId(String key) => ids[normalizeName(action.arg(key))];
      try {
        if (action.tool == 'delete_relation' && recreated.any((p) => p.length == pairOf(action).length && p.containsAll(pairOf(action)))) {
          outcomes.add(ActionOutcome(action, true, 'Incluida en la corrección de la relación ${action.arg('from_class')} → ${action.arg('to_class')}'));
          continue;
        }
        if (action.destructive) {
          outcomes.add(ActionOutcome(action, false, 'Eliminar o renombrar lo hacés vos desde el editor'));
          continue;
        }
        switch (action.tool) {
          case 'create_class':
            final name = action.arg('name');
            if (name.isEmpty) throw const FormatException('falta el nombre');
            if (ids.containsKey(normalizeName(name))) {
              outcomes.add(ActionOutcome(action, false, 'Ya existe la clase $name'));
              continue;
            }
            final created = await api.createClass(diagramId, name, x: 80 + (placed % 5) * 260, y: 80 + (placed ~/ 5) * 240);
            ids[normalizeName(name)] = created['id'] as String;
            placed++;
          case 'add_attribute' || 'add_method':
            final id = classId('class_name');
            if (id == null) throw FormatException('no existe la clase ${action.arg('class_name')}');
            final attribute = action.tool == 'add_attribute';
            await api.addDetail(id, attribute ? 'attributes' : 'methods', action.arg('name'),
                attribute ? ourType(action.args['type']) : ourType(action.args['return_type'], 'void'));
          case 'create_relation':
            final source = classId('from_class'), target = classId('to_class');
            if (source == null || target == null) throw const FormatException('una de las clases no existe');
            final rawType = action.arg('type').toLowerCase(), type = relationTypes.contains(rawType) ? rawType : 'association';
            final src = normalizeMultiplicity(action.arg('src_multiplicity')), dst = normalizeMultiplicity(action.arg('dst_multiplicity'));
            final existing = relations.where((r) => {r['source_id'], r['target_id']}.containsAll({source, target})).firstOrNull;
            if (existing == null) {
              await api.createRelation(diagramId, source, target, type, sourceMultiplicity: src, targetMultiplicity: dst);
            } else if (existing['source_id'] == source) {
              await api.updateRelation(existing['id'] as String, type: type, sourceMultiplicity: src, targetMultiplicity: dst);
              outcomes.add(ActionOutcome(action, true, 'Corregí la relación ${action.arg('from_class')} → ${action.arg('to_class')} ($type${src != null || dst != null ? ' ${src ?? '—'} → ${dst ?? '—'}' : ''})'));
              continue;
            } else if (!_directional.contains(type)) {
              // Same association seen from the other end: keep its direction, swap the multiplicities.
              await api.updateRelation(existing['id'] as String, type: type, sourceMultiplicity: dst, targetMultiplicity: src);
              outcomes.add(ActionOutcome(action, true, 'Corregí la relación ${action.arg('to_class')} → ${action.arg('from_class')} ($type ${dst ?? '—'} → ${src ?? '—'})'));
              continue;
            } else {
              throw FormatException('la relación existente va en sentido contrario: cambiá su dirección desde el editor');
            }
          default:
            throw FormatException('acción desconocida (${action.tool})');
        }
        outcomes.add(ActionOutcome(action, true, action.description));
      } on PlatformApiException catch (error) {
        outcomes.add(ActionOutcome(action, false, '${action.description}: ${error.message}'));
      } on FormatException catch (error) {
        outcomes.add(ActionOutcome(action, false, '${action.description}: ${error.message}'));
      }
    }
    return outcomes;
  }
}
