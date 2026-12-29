// Keep the same as supabase/migrations/20261228000000_linkedin_check.sql,
// which enforces it.
final _profileLink = RegExp(
  r'^(https?://)?([a-z0-9-]+\.)?linkedin\.com/in/[^\s/?#]+\S*$',
  caseSensitive: false,
);

const linkedinError =
    'Use your LinkedIn profile link, like https://linkedin.com/in/you.';

/// Whether [input] is blank or a LinkedIn profile link.
bool isValidLinkedin(String input) =>
    input.trim().isEmpty || _profileLink.hasMatch(input.trim());

/// A valid [input] as https://..., or null when it's blank.
String? normalizeLinkedin(String input) {
  final text = input.trim();
  if (text.isEmpty) return null;
  return 'https://${text.replaceFirst(RegExp('^https?://', caseSensitive: false), '')}';
}
