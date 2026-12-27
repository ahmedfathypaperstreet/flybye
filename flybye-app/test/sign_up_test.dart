import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flybye/features/auth/screens/sign_up_screen.dart';
import 'package:flybye/features/auth/services/auth_service.dart';
import 'package:flybye/features/profile/screens/settings_screen.dart';
import 'package:go_router/go_router.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

class FakeAuth implements AuthService {
  int signUps = 0;

  @override
  Future<AuthResponse> signUp({
    required String email,
    required String password,
    required String displayName,
  }) async {
    signUps++;
    return AuthResponse();
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  testWidgets('sign-up needs the 18+ and terms box ticked', (tester) async {
    final auth = FakeAuth();
    final router = GoRouter(
      routes: [
        GoRoute(path: '/', builder: (_, __) => const SignUpScreen()),
        GoRoute(path: '/onboarding', builder: (_, __) => const Text('Onboarding')),
      ],
    );
    await tester.pumpWidget(
      ProviderScope(
        overrides: [authServiceProvider.overrideWithValue(auth)],
        child: MaterialApp.router(routerConfig: router),
      ),
    );
    final fields = find.byType(TextFormField);
    for (final (i, text) in ['Ana', 'Test', 'ana@example.test', 'long-enough'].indexed) {
      await tester.enterText(fields.at(i), text);
    }

    Future<void> tapContinue() async {
      await tester.ensureVisible(find.text('Continue'));
      await tester.tap(find.text('Continue'));
      await tester.pumpAndSettle();
    }

    await tapContinue();
    expect(find.text('Confirm your age and agree to continue'), findsOneWidget);
    expect(auth.signUps, 0);

    await tester.ensureVisible(find.byType(Checkbox));
    await tester.tap(find.byType(Checkbox));
    await tapContinue();
    expect(auth.signUps, 1);
    expect(find.text('Onboarding'), findsOneWidget);
  });

  testWidgets('settings links to the terms', (tester) async {
    await tester.pumpWidget(
      const ProviderScope(child: MaterialApp(home: SettingsScreen())),
    );
    expect(find.text('Terms of Service'), findsOneWidget);
    expect(find.text('Privacy Policy'), findsOneWidget);
  });
}
