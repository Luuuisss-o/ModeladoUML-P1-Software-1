// "Diagramador" mode: sign in to the UML platform and pick a diagram. The editor, the on-device AI and
// the photo import open from the diagram screen.

import 'package:flutter/material.dart';

import 'diagram_editor_screen.dart';
import 'platform_api.dart';
import 'team_model_manager.dart';

class TeamLoginScreen extends StatefulWidget {
  const TeamLoginScreen({super.key});
  @override
  State<TeamLoginScreen> createState() => _TeamLoginScreenState();
}

class _TeamLoginScreenState extends State<TeamLoginScreen> {
  final _url = TextEditingController(), _email = TextEditingController(), _password = TextEditingController();
  bool _busy = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _restore();
  }

  Future<void> _restore() async {
    final session = await TeamSession.load();
    _url.text = session.baseUrl;
    if (session.token != null) {
      final api = PlatformApi(baseUrl: session.baseUrl, token: session.token);
      try {
        final me = await api.me();
        if (mounted) _open(api, me['name'] as String? ?? session.userName ?? '');
        return;
      } on PlatformApiException {
        await TeamSession.signOut(); // expired or revoked: ask again
      }
    }
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _signIn() async {
    setState(() { _busy = true; _error = null; });
    final api = PlatformApi(baseUrl: _url.text);
    try {
      final token = await api.signIn(_email.text, _password.text);
      final me = await api.me();
      await TeamSession.save(api.baseUrl, token, me['name'] as String? ?? '');
      _password.clear();
      if (mounted) _open(api, me['name'] as String? ?? '');
    } on PlatformApiException catch (error) {
      setState(() { _busy = false; _error = error.message; });
    } on FormatException {
      setState(() { _busy = false; _error = 'La dirección del servidor no es válida.'; });
    }
  }

  void _open(PlatformApi api, String userName) => Navigator.of(context).pushReplacement(
      MaterialPageRoute(builder: (_) => DiagramListScreen(api: api, userName: userName)));

  @override
  void dispose() {
    _url.dispose(); _email.dispose(); _password.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Diagramador UML')),
        body: _busy && _error == null && _email.text.isEmpty
            ? const Center(child: CircularProgressIndicator())
            : ListView(padding: const EdgeInsets.all(20), children: [
                const Text('Iniciá sesión con tu cuenta de la plataforma para editar los diagramas del equipo.'),
                const SizedBox(height: 16),
                TextField(controller: _url, decoration: const InputDecoration(labelText: 'Servidor', helperText: 'Emulador: http://10.0.2.2:8000 · Celular: http://<IP de la PC>:8000'), keyboardType: TextInputType.url),
                TextField(controller: _email, decoration: const InputDecoration(labelText: 'Correo'), keyboardType: TextInputType.emailAddress, autofillHints: const [AutofillHints.email]),
                TextField(controller: _password, decoration: const InputDecoration(labelText: 'Contraseña'), obscureText: true, onSubmitted: (_) => _signIn()),
                const SizedBox(height: 16),
                if (_error != null) Padding(padding: const EdgeInsets.only(bottom: 12), child: Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error))),
                FilledButton(onPressed: _busy ? null : _signIn, child: Text(_busy ? 'Ingresando…' : 'Ingresar')),
              ]),
      );
}

class DiagramListScreen extends StatefulWidget {
  const DiagramListScreen({super.key, required this.api, required this.userName});
  final PlatformApi api;
  final String userName;
  @override
  State<DiagramListScreen> createState() => _DiagramListScreenState();
}

class _DiagramListScreenState extends State<DiagramListScreen> {
  late Future<List<Map<String, dynamic>>> _diagrams = widget.api.diagrams();

  Future<void> _signOut() async {
    await TeamSession.signOut();
    if (mounted) Navigator.of(context).pushReplacement(MaterialPageRoute(builder: (_) => const TeamLoginScreen()));
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text('Diagramas de ${widget.userName.split(' ').first}'), actions: [
          IconButton(tooltip: 'Cerrar sesión', icon: const Icon(Icons.logout), onPressed: _signOut),
        ]),
        body: RefreshIndicator(
          onRefresh: () async => setState(() => _diagrams = widget.api.diagrams()),
          child: FutureBuilder<List<Map<String, dynamic>>>(
            future: _diagrams,
            builder: (context, snapshot) {
              if (snapshot.hasError) {
                return ListView(padding: const EdgeInsets.all(20), children: [Text('${snapshot.error}')]);
              }
              if (!snapshot.hasData) return const Center(child: CircularProgressIndicator());
              final items = snapshot.data!.reversed.toList(); // most recently updated first
              if (items.isEmpty) {
                return ListView(padding: const EdgeInsets.all(20), children: const [Text('Todavía no tenés diagramas. Creálos desde la web o pedí que te agreguen como miembro.')]);
              }
              return ListView.separated(
                itemCount: items.length,
                separatorBuilder: (_, _) => const Divider(height: 1),
                itemBuilder: (context, index) {
                  final d = items[index];
                  final role = d['is_owner'] == true ? 'Propietario' : d['member_role'] == 'editor' ? 'Editor' : 'Lector';
                  return ListTile(
                    title: Text(d['title'] as String? ?? 'Sin título'),
                    subtitle: Text(role),
                    trailing: const Icon(Icons.chevron_right),
                    onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => DiagramEditorScreen(
                          api: widget.api, diagramId: d['id'] as String, title: d['title'] as String? ?? '', userName: widget.userName,
                          canEdit: d['is_owner'] == true || d['member_role'] == 'editor'))),
                  );
                },
              );
            },
          ),
        ),
      );
}
