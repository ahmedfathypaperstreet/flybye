import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flybye/core/linkedin.dart';
import 'package:flybye/features/profile/data/profile_repo.dart';
import 'package:flybye/features/profile/screens/profile_edit_screen.dart';
import 'package:go_router/go_router.dart';

class FakeProfiles implements ProfileRepo {
  final saved = <String?>[];

  @override
  Future<Profile> myProfile() async =>
      Profile.fromRow({'id': 'ana-1', 'display_name': 'Ana'});

  @override
  dynamic noSuchMethod(Invocation invocation) {
    if (invocation.memberName == #updateProfile) {
      saved.add(invocation.namedArguments[#linkedinUrl] as String?);
      return Future<void>.value();
    }
    return super.noSuchMethod(invocation);
  }
}

void main() {
  test('accepts LinkedIn profile links and saves them as https', () {
    const links = {
      'https://linkedin.com/in/ana': 'https://linkedin.com/in/ana',
      ' www.linkedin.com/in/ana/?utm_source=share ':
          'https://www.linkedin.com/in/ana/?utm_source=share',
      'HTTP://uk.LinkedIn.com/in/ana': 'https://uk.LinkedIn.com/in/ana',
      '  ': null,
    };
    links.forEach((input, saved) {
      expect(isValidLinkedin(input), isTrue, reason: input);
      expect(normalizeLinkedin(input), saved);
    });
  });

  test('rejects anything else', () {
    for (final input in [
      'banana',
      'javascript:alert(1)',
      'javascript:alert(1)//linkedin.com/in/ana',
      'https://evil.com/linkedin.com/in/ana',
      'https://linkedin.com.evil.com/in/ana',
      'https://evillinkedin.com/in/ana',
      'https://linkedin.com/in/',
      'https://linkedin.com/in/ana\njavascript:alert(1)',
    ]) {
      expect(isValidLinkedin(input), isFalse, reason: input);
    }
  });

  testWidgets('edit profile stops a bad link and saves a good one', (tester) async {
    tester.view.physicalSize = const Size(1200, 3600);
    addTearDown(tester.view.resetPhysicalSize);
    final repo = FakeProfiles();
    final router = GoRouter(
      initialLocation: '/edit',
      routes: [
        GoRoute(
          path: '/',
          builder: (_, __) => const Scaffold(),
          routes: [
            GoRoute(path: 'edit', builder: (_, __) => const ProfileEditScreen()),
          ],
        ),
      ],
    );
    await tester.pumpWidget(
      ProviderScope(
        overrides: [profileRepoProvider.overrideWithValue(repo)],
        child: MaterialApp.router(routerConfig: router),
      ),
    );
    await tester.pumpAndSettle();

    final field = find.widgetWithText(TextField, 'LinkedIn URL');
    await tester.enterText(field, 'javascript:alert(1)');
    await tester.tap(find.text('Save profile'));
    await tester.pump();
    expect(find.text(linkedinError), findsOneWidget);
    expect(repo.saved, isEmpty);

    await tester.enterText(field, 'linkedin.com/in/ana');
    await tester.tap(find.text('Save profile'));
    await tester.pumpAndSettle();
    expect(repo.saved, ['https://linkedin.com/in/ana']);
  });
}
