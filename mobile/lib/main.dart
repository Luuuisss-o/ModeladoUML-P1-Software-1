import 'package:flutter/material.dart';

import 'features/home_page.dart';
import 'team/team_screens.dart';

void main() => runApp(const UapApp());

class UapApp extends StatelessWidget {
  const UapApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Protocolo de Asistente Universal',
      theme: ThemeData(
        colorScheme: ColorScheme.fromSeed(seedColor: const Color(0xff165dff)),
        useMaterial3: true,
        scaffoldBackgroundColor: const Color(0xfff6f7fb),
      ),
      home: const ModeSelectorScreen(),
    );
  }
}

/// Entry screen: the UML editor of the team, or the universal client of a generated Spring API (UAP).
class ModeSelectorScreen extends StatelessWidget {
  const ModeSelectorScreen({super.key});

  @override
  Widget build(BuildContext context) {
    Widget option(IconData icon, String title, String text, Widget Function() page) => Card(
          child: ListTile(
            contentPadding: const EdgeInsets.all(16),
            leading: Icon(icon, size: 36),
            title: Text(title, style: Theme.of(context).textTheme.titleMedium),
            subtitle: Padding(padding: const EdgeInsets.only(top: 6), child: Text(text)),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => page())),
          ),
        );
    return Scaffold(
      appBar: AppBar(title: const Text('Elegí cómo trabajar')),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        option(Icons.account_tree, 'Diagramador UML',
            'Editá los diagramas del equipo, importá un diagrama desde una foto y consultá a la IA del equipo, que corre en este celular.',
            () => const TeamLoginScreen()),
        option(Icons.api, 'API generada (UAP)',
            'Conectate al backend Spring Boot generado por el diagramador y operá sus datos por voz o texto, sin conexión.',
            () => const HomePage()),
      ]),
    );
  }
}
