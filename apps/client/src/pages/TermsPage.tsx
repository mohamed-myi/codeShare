import { InlineLink, LegalList, LegalPage, LegalSection } from "../components/legal/LegalPage.tsx";
import { usePageTitle } from "../hooks/usePageTitle.ts";

export function TermsPage() {
  usePageTitle("Terms");
  return (
    <LegalPage title="Terms of Use">
      <p className="max-w-[70ch] text-sm leading-relaxed text-[var(--color-text-secondary)]">
        These terms apply to the hosted CodeShare service. By using it, you agree to them.
      </p>

      <LegalSection title="Acceptable use">
        <p>When you use CodeShare, don't:</p>
        <LegalList>
          <li>
            Attack the service, overload it, or try to get around its security or its invite access.
          </li>
          <li>
            Use code execution for anything other than solving problems, such as mining or scanning
            networks, or try to break out of its sandbox.
          </li>
          <li>Try to get around the rate limits or the usage caps.</li>
          <li>Share unlawful content, or content you don't have the right to share.</li>
        </LegalList>
      </LegalSection>

      <LegalSection title="No warranty">
        <p>
          CodeShare is provided as is, with no warranty of any kind. It may be unavailable at any
          time. Rooms and the code in them may be reset or ended at any time, for example when the
          server restarts. Daily usage caps can also pause runs, hints or the AI interviewer until
          the next day. Keep your own copy of any code you want to keep.
        </p>
      </LegalSection>

      <LegalSection title="AI features">
        <p>
          AI hints, AI interviewer replies and most of each scorecard come from language models.
          They can be wrong, so check them yourself. A scorecard is practice feedback, not a hiring
          decision.
        </p>
      </LegalSection>

      <LegalSection title="Your code">
        <p>
          You keep all rights to the code you write. CodeShare sends it to the services listed on
          the <InlineLink to="/privacy">Privacy page</InlineLink> to run it, give hints and power
          the AI interviewer.
        </p>
      </LegalSection>

      <LegalSection title="Problems">
        <p>
          Problem statements belong to their respective owners. Imported problems keep a link to
          their source.
        </p>
      </LegalSection>

      <LegalSection title="The software">
        <p>
          The CodeShare software is released under the MIT License. These terms cover your use of
          the hosted service.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
