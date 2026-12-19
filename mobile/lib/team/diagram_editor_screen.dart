// Simplified editor for the phone: classes as cards (attributes and methods), relations as a list,
// and forms to create, rename and delete. Positions are kept as they are; layout stays in the web.

import 'package:flutter/material.dart';

import 'photo_import_screen.dart';
import 'platform_api.dart';
import 'team_assistant_screen.dart';

const attributeTypes = ['string', 'integer', 'long', 'decimal', 'boolean', 'date', 'datetime', 'uuid'];
const returnTypes = ['void', ...attributeTypes];
const relationLabels = {
  'association': 'Asociación', 'aggregation': 'Agregación (parte → todo)', 'composition': 'Composición (parte → todo)',
  'inheritance': 'Herencia (hija → padre)', 'dependency': 'Dependencia',
};

class DiagramEditorScreen extends StatefulWidget {
  const DiagramEditorScreen({super.key, required this.api, required this.diagramId, required this.title, required this.userName, required this.canEdit});
  final PlatformApi api;
  final String diagramId, title, userName;
  final bool canEdit;
  @override
  State<DiagramEditorScreen> createState() => _DiagramEditorScreenState();
}

class _DiagramEditorScreenState extends State<DiagramEditorScreen> {
  Map<String, dynamic>? _diagram;
  String? _error;
  bool _busy = false;

  List<Map<String, dynamic>> get _classes => [for (final c in (_diagram?['classes'] as List? ?? const [])) (c as Map).cast<String, dynamic>()];
  List<Map<String, dynamic>> get _relations => [for (final r in (_diagram?['relations'] as List? ?? const [])) (r as Map).cast<String, dynamic>()];

  @override
  void initState() {
    super.initState();
    _reload();
  }

  Future<void> _reload() async {
    try {
      final diagram = await widget.api.diagram(widget.diagramId);
      if (mounted) setState(() { _diagram = diagram; _error = null; });
    } on PlatformApiException catch (error) {
      if (mounted) setState(() => _error = error.message);
    }
  }

  /// Runs one change, shows its error if any, and reloads so the screen matches the server.
  Future<void> _change(Future<void> Function() action, [String? done]) async {
    setState(() => _busy = true);
    try {
      await action();
      if (done != null && mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(done)));
    } on PlatformApiException catch (error) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(error.message)));
    } finally {
      await _reload();
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<String?> _askText(String title, {String initial = '', String label = 'Nombre'}) {
    final controller = TextEditingController(text: initial);
    return showDialog<String>(context: context, builder: (context) => AlertDialog(
          title: Text(title),
          content: TextField(controller: controller, autofocus: true, decoration: InputDecoration(labelText: label), onSubmitted: (v) => Navigator.pop(context, v.trim())),
          actions: [
            TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancelar')),
            FilledButton(onPressed: () => Navigator.pop(context, controller.text.trim()), child: const Text('Aceptar')),
          ],
        ));
  }

  Future<bool> _confirm(String text) async => await showDialog<bool>(context: context, builder: (context) => AlertDialog(
            content: Text(text),
            actions: [
              TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancelar')),
              FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Eliminar')),
            ],
          )) ?? false;

  Future<void> _newClass() async {
    final name = await _askText('Nueva clase');
    if (name == null || name.isEmpty) return;
    final n = _classes.length;
    await _change(() => widget.api.createClass(widget.diagramId, name, x: 80 + (n % 5) * 260, y: 80 + (n ~/ 5) * 240), 'Clase $name creada');
  }

  Future<void> _newDetail(Map<String, dynamic> cls, bool attribute) async {
    final name = TextEditingController();
    var type = attribute ? 'string' : 'void';
    final result = await showDialog<bool>(context: context, builder: (context) => StatefulBuilder(builder: (context, setDialog) => AlertDialog(
          title: Text(attribute ? 'Nuevo atributo en ${cls['name']}' : 'Nuevo método en ${cls['name']}'),
          content: Column(mainAxisSize: MainAxisSize.min, children: [
            TextField(controller: name, autofocus: true, decoration: const InputDecoration(labelText: 'Nombre')),
            DropdownButtonFormField<String>(
              initialValue: type,
              decoration: InputDecoration(labelText: attribute ? 'Tipo' : 'Devuelve'),
              items: [for (final t in attribute ? attributeTypes : returnTypes) DropdownMenuItem(value: t, child: Text(t))],
              onChanged: (v) => setDialog(() => type = v ?? type),
            ),
          ]),
          actions: [
            TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancelar')),
            FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Agregar')),
          ],
        )));
    if (result != true || name.text.trim().isEmpty) return;
    await _change(() => widget.api.addDetail(cls['id'] as String, attribute ? 'attributes' : 'methods', name.text.trim(), type));
  }

  Future<void> _newRelation() async {
    if (_classes.length < 2) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Hacen falta al menos dos clases.')));
      return;
    }
    String source = _classes[0]['id'] as String, target = _classes[1]['id'] as String, type = 'association';
    final src = TextEditingController(), dst = TextEditingController();
    final ok = await showDialog<bool>(context: context, builder: (context) => StatefulBuilder(builder: (context, setDialog) {
          DropdownButtonFormField<String> pick(String label, String value, void Function(String) set) => DropdownButtonFormField<String>(
                initialValue: value, decoration: InputDecoration(labelText: label),
                items: [for (final c in _classes) DropdownMenuItem(value: c['id'] as String, child: Text(c['name'] as String))],
                onChanged: (v) => setDialog(() => set(v!)));
          return AlertDialog(
            title: const Text('Nueva relación'),
            content: SingleChildScrollView(child: Column(mainAxisSize: MainAxisSize.min, children: [
              pick('Origen', source, (v) => source = v),
              pick('Destino', target, (v) => target = v),
              DropdownButtonFormField<String>(initialValue: type, decoration: const InputDecoration(labelText: 'Tipo'),
                  items: [for (final e in relationLabels.entries) DropdownMenuItem(value: e.key, child: Text(e.value))],
                  onChanged: (v) => setDialog(() => type = v!)),
              Row(children: [
                Expanded(child: TextField(controller: src, decoration: const InputDecoration(labelText: 'Mult. origen', hintText: '1'))),
                const SizedBox(width: 12),
                Expanded(child: TextField(controller: dst, decoration: const InputDecoration(labelText: 'Mult. destino', hintText: '0..*'))),
              ]),
            ])),
            actions: [
              TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancelar')),
              FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Crear')),
            ],
          );
        }));
    if (ok != true) return;
    await _change(() => widget.api.createRelation(widget.diagramId, source, target, type, sourceMultiplicity: src.text.trim(), targetMultiplicity: dst.text.trim()), 'Relación creada');
  }

  void _classMenu(Map<String, dynamic> cls) => showModalBottomSheet<void>(context: context, builder: (sheet) => SafeArea(child: Wrap(children: [
        ListTile(leading: const Icon(Icons.edit), title: const Text('Renombrar'), onTap: () async {
          Navigator.pop(sheet);
          final name = await _askText('Renombrar ${cls['name']}', initial: cls['name'] as String);
          if (name != null && name.isNotEmpty && name != cls['name']) await _change(() => widget.api.renameClass(cls['id'] as String, name));
        }),
        ListTile(leading: const Icon(Icons.text_fields), title: const Text('Agregar atributo'), onTap: () { Navigator.pop(sheet); _newDetail(cls, true); }),
        ListTile(leading: const Icon(Icons.functions), title: const Text('Agregar método'), onTap: () { Navigator.pop(sheet); _newDetail(cls, false); }),
        ListTile(leading: Icon(Icons.delete, color: Theme.of(context).colorScheme.error), title: const Text('Eliminar clase'), onTap: () async {
          Navigator.pop(sheet);
          if (await _confirm('¿Eliminar la clase ${cls['name']} con sus atributos, métodos y relaciones?')) {
            await _change(() => widget.api.deleteClass(cls['id'] as String), 'Clase eliminada');
          }
        }),
      ])));

  void _openAssistant() => Navigator.of(context).push(MaterialPageRoute(builder: (_) => TeamAssistantScreen(
        api: widget.api, diagramId: widget.diagramId, userName: widget.userName, canEdit: widget.canEdit))).then((_) => _reload());

  void _openPhoto() => Navigator.of(context).push(MaterialPageRoute(builder: (_) => PhotoImportScreen(api: widget.api, diagramId: widget.diagramId))).then((_) => _reload());

  Widget _detailRow(String text, String kind, String id) => Row(children: [
        Expanded(child: Text(text, style: const TextStyle(fontFamily: 'monospace', fontSize: 13))),
        if (widget.canEdit)
          IconButton(visualDensity: VisualDensity.compact, iconSize: 18, tooltip: 'Eliminar', icon: const Icon(Icons.close),
              onPressed: () async { if (await _confirm('¿Eliminar $text?')) await _change(() => widget.api.deleteDetail(kind, id)); }),
      ]);

  @override
  Widget build(BuildContext context) {
    final names = {for (final c in _classes) c['id']: c['name']};
    return Scaffold(
      appBar: AppBar(title: Text(widget.title), actions: [
        IconButton(tooltip: 'IA del equipo en este celular', icon: const Icon(Icons.psychology_alt), onPressed: _openAssistant),
        if (widget.canEdit) IconButton(tooltip: 'Importar desde foto', icon: const Icon(Icons.photo_camera), onPressed: _openPhoto),
        IconButton(tooltip: 'Actualizar', icon: const Icon(Icons.refresh), onPressed: _reload),
      ], bottom: _busy ? const PreferredSize(preferredSize: Size.fromHeight(3), child: LinearProgressIndicator()) : null),
      floatingActionButton: widget.canEdit
          ? FloatingActionButton.extended(onPressed: _busy ? null : _newClass, icon: const Icon(Icons.add), label: const Text('Clase'))
          : null,
      body: _error != null
          ? Center(child: Padding(padding: const EdgeInsets.all(20), child: Text(_error!)))
          : _diagram == null
              ? const Center(child: CircularProgressIndicator())
              : RefreshIndicator(
                  onRefresh: _reload,
                  child: ListView(padding: const EdgeInsets.fromLTRB(12, 12, 12, 96), children: [
                    if (!widget.canEdit) const Card(child: ListTile(leading: Icon(Icons.visibility), title: Text('Solo lectura: tu rol en este diagrama no permite editarlo.'))),
                    if (_classes.isEmpty) const Padding(padding: EdgeInsets.all(12), child: Text('El diagrama no tiene clases. Agregá una, importá una foto o pedíselo a la IA.')),
                    for (final c in _classes)
                      Card(child: Padding(padding: const EdgeInsets.fromLTRB(14, 6, 6, 10), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Row(children: [
                          Expanded(child: Text(c['name'] as String, style: Theme.of(context).textTheme.titleMedium)),
                          if (widget.canEdit) IconButton(tooltip: 'Opciones de ${c['name']}', icon: const Icon(Icons.more_vert), onPressed: () => _classMenu(c)),
                        ]),
                        for (final a in (c['attributes'] as List? ?? const [])) _detailRow('${a['name']}: ${a['type']}', 'attributes', a['id'] as String),
                        if ((c['methods'] as List? ?? const []).isNotEmpty) const Divider(),
                        for (final m in (c['methods'] as List? ?? const [])) _detailRow('${m['name']}(): ${m['type']}', 'methods', m['id'] as String),
                      ]))),
                    const SizedBox(height: 8),
                    Row(children: [
                      Expanded(child: Text('Relaciones', style: Theme.of(context).textTheme.titleMedium)),
                      if (widget.canEdit) TextButton.icon(onPressed: _busy ? null : _newRelation, icon: const Icon(Icons.add_link), label: const Text('Nueva')),
                    ]),
                    if (_relations.isEmpty) const Text('Sin relaciones.'),
                    for (final r in _relations)
                      ListTile(
                        dense: true,
                        title: Text('${names[r['source_id']] ?? '?'} → ${names[r['target_id']] ?? '?'}'),
                        subtitle: Text([relationLabels[r['type']] ?? r['type'], if (r['source_multiplicity'] != null || r['target_multiplicity'] != null) '${r['source_multiplicity'] ?? ''} → ${r['target_multiplicity'] ?? ''}'].join(' · ')),
                        trailing: widget.canEdit
                            ? IconButton(tooltip: 'Eliminar relación', icon: const Icon(Icons.link_off), onPressed: () async {
                                if (await _confirm('¿Eliminar la relación ${names[r['source_id']]} → ${names[r['target_id']]}?')) await _change(() => widget.api.deleteRelation(r['id'] as String));
                              })
                            : null,
                      ),
                  ]),
                ),
    );
  }
}
