// Import a diagram from a photo, as in the web: pick an image, the platform reads it, the person
// chooses which detected classes to add. Reading the photo is done by the SERVER's vision AI (the
// same as the web); unlike the assistant, it does not run on the phone.

import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'platform_api.dart';

class PhotoImportScreen extends StatefulWidget {
  const PhotoImportScreen({super.key, required this.api, required this.diagramId, this.channel = const MethodChannel('uap/model_picker')});
  final PlatformApi api;
  final String diagramId;
  final MethodChannel channel;
  @override
  State<PhotoImportScreen> createState() => _PhotoImportScreenState();
}

class _PhotoImportScreenState extends State<PhotoImportScreen> {
  File? _image;
  Map<String, dynamic>? _proposal;
  String? _error;
  bool _busy = false;

  List<Map<String, dynamic>> get _classes => [for (final c in (_proposal?['classes'] as List? ?? const [])) (c as Map).cast<String, dynamic>()];

  Future<void> _pick() async {
    setState(() { _error = null; _proposal = null; });
    final picked = await widget.channel.invokeMapMethod<String, String>('pickImage');
    if (picked == null) return;
    final file = File(picked['path']!);
    setState(() { _image = file; _busy = true; });
    try {
      final proposal = await widget.api.detectPhoto(widget.diagramId, await file.readAsBytes(), file.uri.pathSegments.last, picked['mime']!);
      if (mounted) setState(() => _proposal = proposal);
    } on PlatformApiException catch (error) {
      if (mounted) setState(() => _error = error.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _apply() async {
    setState(() { _busy = true; _error = null; });
    try {
      await widget.api.applyPhoto(widget.diagramId, _proposal!);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Se agregaron ${_classes.where((c) => c['selected'] != false).length} clase(s) al diagrama.')));
      Navigator.of(context).pop();
    } on PlatformApiException catch (error) {
      if (mounted) setState(() { _error = error.message; _busy = false; });
    }
  }

  @override
  Widget build(BuildContext context) {
    final warnings = [for (final w in (_proposal?['warnings'] as List? ?? const [])) w.toString()];
    final selected = _classes.where((c) => c['selected'] != false).length;
    return Scaffold(
      appBar: AppBar(title: const Text('Importar desde foto')),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        const Text('Elegí una foto de un diagrama de clases (pizarra, cuaderno o captura). '
            'La lectura la hace la IA del servidor de la plataforma, igual que en la web; después elegís qué clases agregar.'),
        const SizedBox(height: 12),
        OutlinedButton.icon(onPressed: _busy ? null : _pick, icon: const Icon(Icons.photo_library), label: Text(_image == null ? 'Elegir foto' : 'Elegir otra foto')),
        if (_image != null) Padding(padding: const EdgeInsets.symmetric(vertical: 12), child: ClipRRect(borderRadius: BorderRadius.circular(8), child: Image.file(_image!, height: 220, fit: BoxFit.contain))),
        if (_busy) const Padding(padding: EdgeInsets.all(12), child: Row(children: [CircularProgressIndicator(), SizedBox(width: 12), Expanded(child: Text('Leyendo la foto…'))])),
        if (_error != null) Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
        if (_proposal != null) ...[
          Text('Clases detectadas', style: Theme.of(context).textTheme.titleMedium),
          for (final c in _classes)
            CheckboxListTile(
              value: c['selected'] != false,
              onChanged: (v) => setState(() => c['selected'] = v ?? false),
              title: Text(c['name'] as String),
              subtitle: Text([
                for (final a in (c['attributes'] as List? ?? const [])) '${a['name']}: ${a['type']}',
                for (final m in (c['methods'] as List? ?? const [])) '${m['name']}()',
              ].join(', ')),
            ),
          if ((_proposal!['relations'] as List? ?? const []).isNotEmpty)
            Text('${(_proposal!['relations'] as List).length} relación(es) entre las clases elegidas también se agregan.'),
          for (final w in warnings) Padding(padding: const EdgeInsets.only(top: 6), child: Text('⚠ $w')),
          const SizedBox(height: 12),
          FilledButton(onPressed: _busy || selected == 0 ? null : _apply, child: Text('Agregar $selected clase(s) al diagrama')),
        ],
      ]),
    );
  }
}
