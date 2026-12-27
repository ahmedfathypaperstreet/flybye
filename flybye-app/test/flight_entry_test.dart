import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flybye/core/supabase_providers.dart';
import 'package:flybye/features/flight/screens/flight_entry_screen.dart';
import 'package:go_router/go_router.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

String _b64(Object o) =>
    base64Url.encode(utf8.encode(jsonEncode(o))).replaceAll('=', '');

/// The Supabase client decodes replies on another isolate, which the test's fake
/// clock doesn't wait for, so give it real time too.
Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 10; i++) {
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 30)),
    );
    await tester.pump(const Duration(milliseconds: 100));
  }
}

/// Fills the form through the flight-number lookup, saves, and returns the
/// writes the app made, in order.
Future<List<String>> _save(WidgetTester tester, {String? rejection}) async {
  final writes = <String>[];
  http.Response json(Object body, [int status = 200, http.BaseRequest? r]) =>
      http.Response(
        jsonEncode(body),
        status,
        headers: {'content-type': 'application/json'},
        request: r,
      );
  final client = SupabaseClient(
    'http://supabase.test',
    'key',
    authOptions: const AuthClientOptions(autoRefreshToken: false),
    httpClient: MockClient((r) async {
      if (r.url.path.endsWith('/flight-lookup')) {
        return json({
          'ok': true,
          'airport_iata': 'JFK',
          'arrival_iata': 'LHR',
          'departure_time': '2030-01-01T10:00:00Z',
          'arrival_time': '2030-01-01T17:00:00Z',
        }, 200, r,);
      }
      writes.add('${r.method} ${r.url.pathSegments.last} ${r.url.query}');
      if (r.method == 'POST' && rejection != null) {
        return json({'message': rejection, 'code': '22023'}, 400, r);
      }
      return r.method == 'POST'
          ? json({'id': 'new-flight'}, 201, r)
          : http.Response('', 204, request: r);
    }),
  );
  final exp = DateTime.now().millisecondsSinceEpoch ~/ 1000 + 3600;
  await client.auth.recoverSession(
    jsonEncode({
      'access_token': '${_b64({'alg': 'HS256'})}.${_b64({'sub': 'ana', 'exp': exp})}.sig',
      'refresh_token': 'r',
      'token_type': 'bearer',
      'expires_in': 3600,
      'expires_at': exp,
      'user': {
        'id': 'ana',
        'aud': 'authenticated',
        'app_metadata': <String, dynamic>{},
        'user_metadata': <String, dynamic>{},
        'created_at': '2026-01-01T00:00:00Z',
      },
    }),
  );

  await tester.pumpWidget(
    ProviderScope(
      overrides: [supabaseClientProvider.overrideWithValue(client)],
      child: MaterialApp.router(
        routerConfig: GoRouter(
          routes: [
            GoRoute(path: '/', builder: (_, __) => const FlightEntryScreen()),
            GoRoute(path: '/discover', builder: (_, __) => const Text('Discover')),
          ],
        ),
      ),
    ),
  );
  await tester.enterText(find.byType(TextField).first, 'DL1');
  await tester.pump(const Duration(seconds: 1));
  await _settle(tester);
  await tester.ensureVisible(find.text('Save itinerary'));
  await tester.tap(find.text('Save itinerary'));
  await _settle(tester);
  return writes;
}

void main() {
  testWidgets('saves the new itinerary before removing the old one', (tester) async {
    final writes = await _save(tester);
    expect(writes[0], startsWith('POST flights'));
    expect(writes[1], startsWith('DELETE flights'));
    expect(writes[1], contains('id=neq.new-flight'));
    expect(writes[2], startsWith('PATCH profiles'));
    expect(find.text('Discover'), findsOneWidget);
  });

  testWidgets('a rejected flight shows why and keeps the old itinerary', (tester) async {
    final writes = await _save(tester, rejection: 'This flight has already landed.');
    expect(writes, hasLength(1));
    expect(find.text('This flight has already landed.'), findsOneWidget);
  });
}
