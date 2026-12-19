// Gets the team's fine-tuned model onto the phone: downloads a new version from the server, checks its
// SHA-256 and keeps it for offline use. Without any trained model it falls back to the base Gemma 3 1B
// bundled in the APK (same architecture, not fine-tuned) and says so.

import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../local_llm/engine.dart';
import '../local_llm/model_manager.dart';
import 'platform_api.dart';

class TeamModel {
  final String path;
  final String label;
  final bool trained;
  const TeamModel(this.path, this.label, {required this.trained});
}

Future<String> fileSha256(File file) async => (await sha256.bind(file.openRead()).first).toString();

class TeamModelManager {
  static const _pathKey = 'team_model_path', _shaKey = 'team_model_sha256', _versionKey = 'team_model_version';

  TeamModelManager({ModelManager? bundled}) : _bundled = bundled ?? ModelManager();
  final ModelManager _bundled;

  Future<TeamModel?> _stored(SharedPreferences prefs) async {
    final path = prefs.getString(_pathKey);
    if (path == null || !await ModelPathPolicy.isValidFile(path)) return null;
    return TeamModel(path, 'Modelo propio ${prefs.getString(_versionKey) ?? ''}'.trim(), trained: true);
  }

  /// [onProgress] receives 0..1 while downloading. [onStatus] receives a short Spanish status line.
  Future<TeamModel> ensure(PlatformApi api, {void Function(double)? onProgress, void Function(String)? onStatus}) async {
    final prefs = await SharedPreferences.getInstance();
    Map<String, dynamic>? info;
    try {
      onStatus?.call('Consultando el modelo del equipo…');
      info = await api.teamModelInfo();
    } on Object {
      info = null; // offline or old server: use what we have
    }
    final stored = await _stored(prefs);
    if (info != null && info['available'] == true) {
      final sha = (info['sha256'] as String).toLowerCase();
      if (stored != null && prefs.getString(_shaKey) == sha) return stored;
      final dir = Directory('${(await getApplicationSupportDirectory()).path}/local-models')..createSync(recursive: true);
      final part = File('${dir.path}/team-assistant.gguf.part'), target = File('${dir.path}/team-assistant.gguf');
      onStatus?.call('Descargando el modelo del equipo (${((info['size'] as num) / 1e6).round()} MB)…');
      await api.downloadTeamModel(part, onProgress: (received, total) => onProgress?.call(received / ((total ?? info!['size'] as num).toDouble())));
      onStatus?.call('Verificando la descarga…');
      if (await fileSha256(part) != sha) {
        await part.delete();
        throw StateError('La descarga del modelo está dañada (SHA-256 distinto). Probá de nuevo.');
      }
      if (await target.exists()) await target.delete();
      await part.rename(target.path);
      await prefs.setString(_pathKey, target.path);
      await prefs.setString(_shaKey, sha);
      await prefs.setString(_versionKey, info['version'] as String? ?? '');
      return TeamModel(target.path, 'Modelo propio ${info['version'] ?? ''}'.trim(), trained: true);
    }
    if (stored != null) return stored;
    onStatus?.call('El servidor no tiene el modelo del equipo: uso el modelo base del celular.');
    return TeamModel(await _bundled.ensureBundledModel(), 'Gemma 3 1B base (sin entrenar)', trained: false);
  }
}

/// Server address and session of the platform (the JWT stays on this device only).
class TeamSession {
  static const _urlKey = 'team_base_url', _tokenKey = 'team_token', _nameKey = 'team_user_name';
  static const defaultUrl = 'http://10.0.2.2:8000'; // Android emulator -> the computer's backend

  final String baseUrl;
  final String? token;
  final String? userName;
  const TeamSession(this.baseUrl, this.token, this.userName);

  static Future<TeamSession> load() async {
    final prefs = await SharedPreferences.getInstance();
    return TeamSession(prefs.getString(_urlKey) ?? defaultUrl, prefs.getString(_tokenKey), prefs.getString(_nameKey));
  }

  static Future<void> save(String baseUrl, String token, String userName) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_urlKey, baseUrl);
    await prefs.setString(_tokenKey, token);
    await prefs.setString(_nameKey, userName);
  }

  static Future<void> signOut() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_tokenKey);
    await prefs.remove(_nameKey);
  }
}
