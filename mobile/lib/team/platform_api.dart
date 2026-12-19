// Client of the UML platform backend (the editor's own API, not a generated Spring API: that one goes
// through UapClient). Same routes the web editor uses, with the member's JWT.

import 'dart:convert';
import 'dart:io';

import 'package:http/http.dart' as http;
import 'package:http_parser/http_parser.dart';

class PlatformApiException implements Exception {
  final int status;
  final String message;
  const PlatformApiException(this.status, this.message);
  bool get unauthorized => status == 401;
  @override
  String toString() => message;
}

/// Readable Spanish message from a FastAPI error body ({"detail": "..."} or a validation list).
String errorMessage(int status, String body) {
  try {
    final data = jsonDecode(body);
    final detail = data is Map ? data['detail'] : null;
    if (detail is String && detail.isNotEmpty) return detail;
    if (detail is List && detail.isNotEmpty) {
      return detail.map((e) => e is Map ? (e['msg'] ?? '').toString().replaceFirst('Value error, ', '') : e.toString()).where((t) => t.isNotEmpty).join('. ');
    }
  } on FormatException {
    // not JSON
  }
  return switch (status) {
    401 => 'La sesión expiró. Iniciá sesión nuevamente.',
    403 => 'No tenés permiso para hacer esto en este diagrama.',
    404 => 'No se encontró lo que buscabas.',
    _ => 'El servidor respondió con un error ($status).',
  };
}

class PlatformApi {
  PlatformApi({required String baseUrl, this.token, http.Client? client})
      : baseUrl = baseUrl.trim().replaceFirst(RegExp(r'/+$'), ''),
        _http = client ?? http.Client();

  final String baseUrl;
  String? token;
  final http.Client _http;
  static const _timeout = Duration(seconds: 30);

  Uri _uri(String path, [Map<String, String>? query]) => Uri.parse('$baseUrl$path').replace(queryParameters: query);
  Map<String, String> get _headers => {'Content-Type': 'application/json', if (token != null) 'Authorization': 'Bearer $token'};

  Future<dynamic> _send(String method, String path, {Object? body, Map<String, String>? query}) async {
    final request = http.Request(method, _uri(path, query))..headers.addAll(_headers);
    if (body != null) request.body = jsonEncode(body);
    final http.Response response;
    try {
      response = await http.Response.fromStream(await _http.send(request).timeout(_timeout));
    } on SocketException {
      throw const PlatformApiException(0, 'No se pudo conectar con el servidor. Revisá la dirección y que estés en la misma red.');
    } on HttpException {
      throw const PlatformApiException(0, 'No se pudo conectar con el servidor.');
    }
    final text = utf8.decode(response.bodyBytes);
    if (response.statusCode >= 400) throw PlatformApiException(response.statusCode, errorMessage(response.statusCode, text));
    return text.isEmpty ? null : jsonDecode(text);
  }

  // ---- session ----
  Future<String> signIn(String email, String password) async {
    final data = await _send('POST', '/auth/sign-in', body: {'email': email.trim(), 'password': password});
    token = (data as Map)['access_token'] as String;
    return token!;
  }

  Future<Map<String, dynamic>> me() async => ((await _send('GET', '/auth/me')) as Map).cast<String, dynamic>();

  // ---- diagrams ----
  Future<List<Map<String, dynamic>>> diagrams() async => [for (final d in (await _send('GET', '/diagrams')) as List) (d as Map).cast<String, dynamic>()];
  Future<Map<String, dynamic>> diagram(String id) async => ((await _send('GET', '/diagrams/$id')) as Map).cast<String, dynamic>();

  Future<Map<String, dynamic>> createClass(String diagramId, String name, {int x = 80, int y = 80}) async =>
      ((await _send('POST', '/diagrams/$diagramId/classes', body: {'name': name, 'x': x, 'y': y})) as Map).cast<String, dynamic>();
  Future<void> renameClass(String classId, String name) => _send('PATCH', '/classes/$classId', body: {'name': name});
  Future<void> deleteClass(String classId) => _send('DELETE', '/classes/$classId');

  /// kind: "attributes" or "methods"; type is the attribute type or the method's return type.
  Future<void> addDetail(String classId, String kind, String name, String type) => _send('POST', '/classes/$classId/$kind', body: {'name': name, 'type': type});
  Future<void> deleteDetail(String kind, String itemId) => _send('DELETE', '/details/$kind/$itemId');

  Future<void> createRelation(String diagramId, String sourceId, String targetId, String type, {String? sourceMultiplicity, String? targetMultiplicity}) =>
      _send('POST', '/diagrams/$diagramId/relations', body: {
        'source_id': sourceId, 'target_id': targetId, 'type': type,
        if (sourceMultiplicity != null && sourceMultiplicity.isNotEmpty) 'source_multiplicity': sourceMultiplicity,
        if (targetMultiplicity != null && targetMultiplicity.isNotEmpty) 'target_multiplicity': targetMultiplicity,
      });
  Future<void> deleteRelation(String relationId) => _send('DELETE', '/relations/$relationId');

  /// Corrects an existing relation in place (type and/or multiplicities).
  Future<void> updateRelation(String relationId, {String? type, String? sourceMultiplicity, String? targetMultiplicity}) => _send('PATCH', '/relations/$relationId', body: {
        if (type != null && type.isNotEmpty) 'type': type,
        if (sourceMultiplicity != null && sourceMultiplicity.isNotEmpty) 'source_multiplicity': sourceMultiplicity,
        if (targetMultiplicity != null && targetMultiplicity.isNotEmpty) 'target_multiplicity': targetMultiplicity,
      });

  // ---- photo import (the photo is read by the server's AI, like in the web) ----
  Future<Map<String, dynamic>> detectPhoto(String diagramId, List<int> bytes, String filename, String mime) async {
    final request = http.MultipartRequest('POST', _uri('/vision/detect', {'diagram_id': diagramId}))
      ..headers.addAll({if (token != null) 'Authorization': 'Bearer $token'})
      ..files.add(http.MultipartFile.fromBytes('file', bytes, filename: filename, contentType: _mediaType(mime)));
    final response = await http.Response.fromStream(await _http.send(request).timeout(const Duration(minutes: 2)));
    final text = utf8.decode(response.bodyBytes);
    if (response.statusCode >= 400) throw PlatformApiException(response.statusCode, errorMessage(response.statusCode, text));
    return (jsonDecode(text) as Map).cast<String, dynamic>();
  }

  Future<void> applyPhoto(String diagramId, Map<String, dynamic> proposal) => _send('POST', '/diagrams/$diagramId/vision/apply', body: proposal);

  // ---- the team's fine-tuned model ----
  Future<Map<String, dynamic>> teamModelInfo() async => ((await _send('GET', '/models/assistant')) as Map).cast<String, dynamic>();

  /// Streams the GGUF to [target], reporting received bytes. The caller verifies the SHA-256.
  Future<void> downloadTeamModel(File target, {void Function(int received, int? total)? onProgress}) async {
    final request = http.Request('GET', _uri('/models/assistant/download'))..headers.addAll(_headers);
    final response = await _http.send(request);
    if (response.statusCode >= 400) {
      throw PlatformApiException(response.statusCode, errorMessage(response.statusCode, await response.stream.bytesToString()));
    }
    final sink = target.openWrite();
    var received = 0;
    try {
      await for (final chunk in response.stream) {
        sink.add(chunk);
        received += chunk.length;
        onProgress?.call(received, response.contentLength);
      }
    } finally {
      await sink.close();
    }
  }

  void close() => _http.close();
}

MediaType? _mediaType(String mime) {
  final parts = mime.split('/');
  return parts.length == 2 ? MediaType(parts[0], parts[1]) : null;
}
