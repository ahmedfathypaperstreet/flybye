import LegalPage, { LegalSection } from "@/components/LegalPage";

const Support = () => (
  <LegalPage title="Help & Support" lastUpdated="November 29, 2026">
    <LegalSection title="Contact Us">
      <p>Questions, feedback, or trouble with your account? Email <a href="mailto:support@flybye.com" className="text-primary underline">support@flybye.com</a> and we'll get back to you as soon as we can.</p>
    </LegalSection>

    <LegalSection title="Safety Concerns">
      <p>If someone makes you uncomfortable, you can block them from their profile or chat in the app. To report a safety issue, email <a href="mailto:trust@flybye.com" className="text-primary underline">trust@flybye.com</a>. Read our <a href="/safety-tips" className="text-primary underline">Safety Tips</a> and <a href="/community-guidelines" className="text-primary underline">Community Guidelines</a> for more.</p>
    </LegalSection>

    <LegalSection title="Privacy & Your Data">
      <p>To access, correct, or delete your data, see our <a href="/privacy" className="text-primary underline">Privacy Policy</a> or email <a href="mailto:legal@flybye.com" className="text-primary underline">legal@flybye.com</a>.</p>
    </LegalSection>
  </LegalPage>
);

export default Support;
