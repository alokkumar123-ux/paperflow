import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;

typedef Json = Map<String, dynamic>;

class PaperFlowApi {
  PaperFlowApi({http.Client? client, FlutterSecureStorage? storage})
    : _client = client ?? http.Client(),
      _storage = storage ?? const FlutterSecureStorage();
  static const base = String.fromEnvironment(
    'PAPERFLOW_URL',
    defaultValue: 'https://paperflow-dev.vercel.app',
  );
  static const project = 'bola-f035f';
  static const apiKey = String.fromEnvironment(
    'FIREBASE_API_KEY',
    defaultValue: 'AIzaSyCzzAByRT4dk70zPtJ2_Fe2mjGm5VHvQYo',
  );
  final http.Client _client;
  final FlutterSecureStorage _storage;
  String? _token, _refresh, uid, email;
  DateTime _expires = DateTime.fromMillisecondsSinceEpoch(0);
  Future<void>? _refreshing;

  bool get signedIn => _refresh != null;
  Future<bool> restore({bool clearOnFailure = true}) async {
    _refresh = await _storage.read(key: 'paperflow.refresh');
    email = await _storage.read(key: 'paperflow.email');
    if (_refresh == null) return false;
    try {
      await token();
      return true;
    } catch (_) {
      if (clearOnFailure) {
        await signOut();
      } else {
        _refresh = null;
      }
      return false;
    }
  }

  Future<void> signIn(String address, String password) async {
    final r = await _client
        .post(
          Uri.https(
            'identitytoolkit.googleapis.com',
            '/v1/accounts:signInWithPassword',
            {'key': apiKey},
          ),
          headers: {'Content-Type': 'application/json'},
          body: jsonEncode({
            'email': address,
            'password': password,
            'returnSecureToken': true,
          }),
        )
        .timeout(const Duration(seconds: 20));
    final data = _json(r);
    _token = data['idToken'];
    _refresh = data['refreshToken'];
    uid = data['localId'];
    email = address;
    _expires = DateTime.now().add(
      Duration(seconds: int.parse(data['expiresIn'].toString())),
    );
    await _storage.write(key: 'paperflow.refresh', value: _refresh);
    await _storage.write(key: 'paperflow.email', value: email);
  }

  Future<void> resetPassword(String address) async {
    _json(
      await _client
          .post(
            Uri.https(
              'identitytoolkit.googleapis.com',
              '/v1/accounts:sendOobCode',
              {'key': apiKey},
            ),
            headers: {'Content-Type': 'application/json'},
            body: jsonEncode({
              'requestType': 'PASSWORD_RESET',
              'email': address,
            }),
          )
          .timeout(const Duration(seconds: 20)),
    );
  }

  Future<void> signOut() async {
    _token = null;
    _refresh = null;
    uid = null;
    email = null;
    await _storage.delete(key: 'paperflow.refresh');
    await _storage.delete(key: 'paperflow.email');
  }

  Future<String> token() async {
    if (_token != null &&
        DateTime.now().isBefore(
          _expires.subtract(const Duration(minutes: 2)),
        )) {
      return _token!;
    }
    if (_refresh == null) throw Exception('Sign in to continue.');
    await (_refreshing ??= _renew().whenComplete(() => _refreshing = null));
    if (_token == null) throw Exception('Session expired. Sign in again.');
    return _token!;
  }

  Future<void> _renew() async {
    final data = _json(
      await _client
          .post(
            Uri.https('securetoken.googleapis.com', '/v1/token', {
              'key': apiKey,
            }),
            body: {'grant_type': 'refresh_token', 'refresh_token': _refresh!},
          )
          .timeout(const Duration(seconds: 20)),
    );
    _token = data['id_token'];
    _refresh = data['refresh_token'];
    uid = data['user_id'];
    _expires = DateTime.now().add(
      Duration(seconds: int.parse(data['expires_in'].toString())),
    );
    await _storage.write(key: 'paperflow.refresh', value: _refresh);
  }

  Json _json(http.Response response) {
    dynamic data;
    try {
      data = jsonDecode(response.body);
    } catch (_) {
      data = null;
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      final error = data is Map ? data['error'] : null;
      final msg = error is Map ? error['message'] : error;
      throw Exception(switch (msg) {
        'INVALID_LOGIN_CREDENTIALS' ||
        'INVALID_PASSWORD' ||
        'EMAIL_NOT_FOUND' => 'Email or password is incorrect.',
        'PERMISSION_DENIED' => 'You do not have access to this shop.',
        'TOKEN_EXPIRED' ||
        'INVALID_REFRESH_TOKEN' => 'Session expired. Sign in again.',
        _ =>
          msg is String
              ? msg
              : 'Request failed (${response.statusCode}). Try again.',
      });
    }
    return data is Map ? Json.from(data) : {};
  }

  Future<http.Response> _request(
    String path,
    Json body, {
    String method = 'POST',
  }) async {
    final request = http.Request(method, Uri.parse('$base$path'));
    request.headers.addAll({
      'Authorization': 'Bearer ${await token()}',
      'Content-Type': 'application/json',
    });
    request.body = jsonEncode(body);
    return http.Response.fromStream(
      await _client.send(request).timeout(const Duration(seconds: 60)),
    ).timeout(const Duration(seconds: 90));
  }

  Future<Json> post(String path, Json body, {String method = 'POST'}) async =>
      _json(await _request(path, body, method: method));
  Future<Uint8List> bytes(String path, Json body) async {
    final r = await _request(path, body);
    if (r.statusCode != 200) _json(r);
    return r.bodyBytes;
  }

  Uri _firestore(String path, [Map<String, String>? query]) => Uri.https(
    'firestore.googleapis.com',
    '/v1/projects/$project/databases/(default)/documents$path',
    query,
  );
  Future<List<Json>> query(
    String collection,
    String field,
    String value,
  ) async {
    final response = await _client
        .post(
          _firestore(':runQuery'),
          headers: {
            'Authorization': 'Bearer ${await token()}',
            'Content-Type': 'application/json',
          },
          body: jsonEncode({
            'structuredQuery': {
              'from': [
                {'collectionId': collection},
              ],
              'where': {
                'fieldFilter': {
                  'field': {'fieldPath': field},
                  'op': 'EQUAL',
                  'value': {'stringValue': value},
                },
              },
            },
          }),
        )
        .timeout(const Duration(seconds: 25));
    if (response.statusCode != 200) _json(response);
    final rows = jsonDecode(response.body) as List;
    return rows
        .where((row) => row['document'] != null)
        .map((row) => _document(Json.from(row['document'])))
        .toList();
  }

  Future<void> update(String collection, String id, Json fields) async {
    final uri = _firestore('/$collection/$id').replace(
      queryParameters: {
        'updateMask.fieldPaths': fields.keys.toList(),
        'currentDocument.exists': 'true',
      },
    );
    final response = await _client
        .patch(
          uri,
          headers: {
            'Authorization': 'Bearer ${await token()}',
            'Content-Type': 'application/json',
          },
          body: jsonEncode({
            'fields': fields.map((key, value) => MapEntry(key, _encode(value))),
          }),
        )
        .timeout(const Duration(seconds: 25));
    _json(response);
  }

  static Json _document(Json doc) => {
    'id': (doc['name'] as String).split('/').last,
    ...((doc['fields'] as Map? ?? {}).map(
      (k, v) => MapEntry(k.toString(), _decode(v)),
    )),
  };
  static dynamic _decode(dynamic value) {
    if (value is! Map) return null;
    if (value.containsKey('integerValue')) {
      return int.tryParse(value['integerValue'].toString());
    }
    if (value.containsKey('doubleValue')) return value['doubleValue'];
    if (value.containsKey('booleanValue')) return value['booleanValue'];
    if (value.containsKey('stringValue')) return value['stringValue'];
    if (value.containsKey('timestampValue')) return value['timestampValue'];
    if (value.containsKey('arrayValue')) {
      return (value['arrayValue']['values'] as List? ?? [])
          .map(_decode)
          .toList();
    }
    if (value.containsKey('mapValue')) {
      return (value['mapValue']['fields'] as Map? ?? {}).map(
        (k, v) => MapEntry(k.toString(), _decode(v)),
      );
    }
    return null;
  }

  static Json _encode(dynamic v) => switch (v) {
    bool v => {'booleanValue': v},
    int v => {'integerValue': v.toString()},
    double v => {'doubleValue': v},
    String v => {'stringValue': v},
    _ => throw ArgumentError('Unsupported field'),
  };
}
