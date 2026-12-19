// The team's AI running ON THIS PHONE: the fine-tuned Gemma model answers questions as a senior
// engineer/mentor and proposes diagram changes, which are applied only when the person confirms.
// Everything runs locally (llama.cpp + offline voice); the server is only used to read the diagram,
// download the model and apply the confirmed changes.

import 'package:flutter/material.dart';

import '../local_llm/engine.dart';
import '../voice/offline_voice.dart';
import 'assistant_prompt.dart';
import 'platform_api.dart';
import 'team_model_manager.dart';
import 'tool_runner.dart';

class _Turn {
  _Turn(this.question);
  final String question;
  AssistantReply? reply;
  String? error;
  List<ActionOutcome>? outcomes;
}

class TeamAssistantScreen extends StatefulWidget {
  const TeamAssistantScreen({super.key, required this.api, required this.diagramId, required this.userName, required this.canEdit, this.engine, this.voice});
  final PlatformApi api;
  final String diagramId, userName;
  final bool canEdit;
  final LocalLlmEngine? engine;
  final OfflineAsrEngine? voice;
  @override
  State<TeamAssistantScreen> createState() => _TeamAssistantScreenState();
}

class _TeamAssistantScreenState extends State<TeamAssistantScreen> {
  late final LocalLlmEngine _engine = widget.engine ?? AndroidLlamaCppEngine();
  late final OfflineAsrEngine _voice = widget.voice ?? SherpaOfflineAsrEngine();
  final _input = TextEditingController();
  final _turns = <_Turn>[];
  TeamModel? _model;
  String _status = 'Preparando la IA del equipo…';
  double? _progress;
  bool _thinking = false, _listening = false, _applying = false;

  @override
  void initState() {
    super.initState();
    _prepare();
  }

  Future<void> _prepare() async {
    try {
      final model = await TeamModelManager().ensure(widget.api,
          onProgress: (p) { if (mounted) setState(() => _progress = p.clamp(0, 1)); },
          onStatus: (s) { if (mounted) setState(() => _status = s); });
      if (mounted) setState(() { _status = 'Cargando ${model.label} en el celular…'; _progress = null; });
      await _engine.load(model.path, contextSize: 4096);
      if (mounted) setState(() { _model = model; _status = model.trained ? 'Lista: ${model.label}' : 'Lista con ${model.label}: responde, pero no es el modelo entrenado del equipo.'; });
    } on Object catch (error) {
      if (mounted) setState(() { _status = 'No se pudo preparar la IA: $error'; _progress = null; });
    }
  }

  List<AssistantTurn> get _history => [
        for (final t in _turns.where((t) => t.reply != null).toList().reversed.take(3).toList().reversed) AssistantTurn(t.question, t.reply!.say),
      ];

  Future<void> _ask([String? spoken]) async {
    final question = (spoken ?? _input.text).trim();
    if (question.isEmpty || _thinking || _model == null) return;
    final turn = _Turn(question);
    final history = _history;
    setState(() { _turns.add(turn); _thinking = true; _input.clear(); });
    try {
      final diagram = await widget.api.diagram(widget.diagramId);
      final message = buildTeamAssistantUserMessage(diagram: diagram, requesterName: widget.userName, question: question, solutionsEnabled: widget.canEdit, history: history);
      turn.reply = parseAssistantReply(await _engine.generate(teamUserTurn(message), maxTokens: 768));
    } on Object catch (error) {
      turn.error = error is PlatformApiException ? error.message : 'La IA no pudo responder: $error';
    } finally {
      if (mounted) setState(() => _thinking = false);
    }
  }

  Future<void> _listen() async {
    if (_listening) {
      await _voice.stop();
      return;
    }
    setState(() => _listening = true);
    try {
      final text = await _voice.listenOnce();
      if (text != null && text.trim().isNotEmpty) await _ask(text);
    } on Object catch (error) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('No pude escucharte: $error')));
    } finally {
      if (mounted) setState(() => _listening = false);
    }
  }

  Future<void> _apply(_Turn turn) async {
    setState(() => _applying = true);
    try {
      final diagram = await widget.api.diagram(widget.diagramId);
      final outcomes = await DiagramToolRunner(widget.api, widget.diagramId).run(turn.reply!.actions, diagram);
      if (mounted) setState(() => turn.outcomes = outcomes);
    } on PlatformApiException catch (error) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(error.message)));
    } finally {
      if (mounted) setState(() => _applying = false);
    }
  }

  @override
  void dispose() {
    _input.dispose();
    _voice.dispose();
    if (widget.engine == null) _engine.unload();
    super.dispose();
  }

  Widget _turnCard(_Turn turn) {
    final theme = Theme.of(context), reply = turn.reply;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Align(alignment: Alignment.centerRight, child: Container(
        margin: const EdgeInsets.only(left: 48, bottom: 6), padding: const EdgeInsets.all(10),
        decoration: BoxDecoration(color: theme.colorScheme.primaryContainer, borderRadius: BorderRadius.circular(10)),
        child: Text(turn.question),
      )),
      if (turn.error != null) Text(turn.error!, style: TextStyle(color: theme.colorScheme.error)),
      if (reply != null)
        Card(child: Padding(padding: const EdgeInsets.all(12), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('IA · ${_model?.label ?? ''}', style: theme.textTheme.labelSmall),
          const SizedBox(height: 4),
          Text(reply.say.isEmpty ? '(sin texto)' : reply.say),
          if (reply.actions.isNotEmpty) ...[
            const Divider(),
            Text(turn.outcomes == null ? 'Cambios propuestos:' : 'Resultado:', style: theme.textTheme.labelLarge),
            for (final a in reply.actions)
              Builder(builder: (_) {
                final outcome = turn.outcomes?.firstWhere((o) => identical(o.action, a));
                final icon = outcome == null ? (a.destructive ? Icons.block : Icons.add_circle_outline) : outcome.done ? Icons.check_circle : Icons.error_outline;
                return ListTile(dense: true, contentPadding: EdgeInsets.zero, leading: Icon(icon, size: 20),
                    title: Text(outcome?.message ?? a.description),
                    subtitle: outcome == null && a.destructive ? const Text('No se aplica desde la IA: hacelo desde el editor') : null);
              }),
            if (turn.outcomes == null && widget.canEdit && reply.actions.any((a) => !a.destructive))
              Align(alignment: Alignment.centerRight, child: FilledButton.icon(
                onPressed: _applying ? null : () => _apply(turn),
                icon: const Icon(Icons.done_all),
                label: Text(_applying ? 'Aplicando…' : 'Aplicar ${reply.actions.where((a) => !a.destructive).length} cambio(s)'),
              )),
            if (!widget.canEdit) const Text('Tu rol es de lectura: no podés aplicar cambios.'),
          ],
        ]))),
      const SizedBox(height: 12),
    ]);
  }

  @override
  Widget build(BuildContext context) {
    final ready = _model != null && !_thinking;
    return Scaffold(
      appBar: AppBar(title: const Text('IA del equipo (en este celular)')),
      body: Column(children: [
        Material(color: Theme.of(context).colorScheme.surfaceContainerHighest, child: ListTile(
          dense: true,
          leading: Icon(_model == null ? Icons.downloading : _model!.trained ? Icons.verified : Icons.info_outline),
          title: Text(_status),
          subtitle: _progress != null ? LinearProgressIndicator(value: _progress) : null,
        )),
        Expanded(child: ListView(padding: const EdgeInsets.all(12), children: [
          if (_turns.isEmpty)
            const Text('Preguntale dudas de diseño ("¿qué es un atributo derivado?", "¿composición o agregación?") '
                'o pedile cambios ("agregá a Cliente el teléfono", "¿qué le falta a Venta?"). '
                'Responde el modelo del equipo dentro del celular; los cambios se aplican solo si los confirmás.'),
          for (final t in _turns) _turnCard(t),
          if (_thinking) const Padding(padding: EdgeInsets.all(8), child: Row(children: [
            SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)), SizedBox(width: 10), Text('Pensando en el celular…'),
          ])),
        ])),
        SafeArea(child: Padding(padding: const EdgeInsets.fromLTRB(12, 4, 8, 8), child: Row(children: [
          Expanded(child: TextField(controller: _input, enabled: ready, minLines: 1, maxLines: 4, textInputAction: TextInputAction.send,
              onSubmitted: (_) => _ask(), decoration: const InputDecoration(hintText: 'Escribí tu consulta'))),
          IconButton(tooltip: _listening ? 'Detener' : 'Dictar por voz', onPressed: ready || _listening ? _listen : null,
              icon: Icon(_listening ? Icons.stop_circle : Icons.mic)),
          IconButton(tooltip: 'Enviar', onPressed: ready ? _ask : null, icon: const Icon(Icons.send)),
        ]))),
      ]),
    );
  }
}
