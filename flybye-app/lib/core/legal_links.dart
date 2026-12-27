import 'package:url_launcher/url_launcher.dart';

Future<void> openTerms() => launchUrl(Uri.parse('https://flybye.app/terms'));

Future<void> openPrivacyPolicy() =>
    launchUrl(Uri.parse('https://flybye.app/privacy'));
