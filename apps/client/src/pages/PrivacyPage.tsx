import { InlineLink, LegalList, LegalPage, LegalSection } from "../components/legal/LegalPage.tsx";
import { usePageTitle } from "../hooks/usePageTitle.ts";
import { LOG_RETENTION_NOTE } from "../lib/siteConfig.ts";

export function PrivacyPage() {
  usePageTitle("Privacy");
  return (
    <LegalPage title="Privacy">
      <LegalSection title="No accounts">
        <p>
          CodeShare has no accounts. You enter a display name for each room. The server keeps it in
          memory with the room and doesn't save it to the database. If you message the AI
          interviewer, your display name is written to the server logs.
        </p>
      </LegalSection>

      <LegalSection title="Rooms and code">
        <p>
          Rooms and the code typed in them are only kept in server memory. By default, a room is
          deleted within about 5 minutes after the last person leaves. A room that no one joins is
          deleted after 30 minutes. A server restart ends every room. Your code isn't saved to the
          database.
        </p>
      </LegalSection>

      <LegalSection title="Third-party services">
        <LegalList>
          <li>
            Run and Submit send your code and the test cases to Judge0, a third-party code execution
            service reached through RapidAPI.
          </li>
          <li>
            When a problem's stored hints run out and AI hints are on, the problem, your code
            without comments and earlier hints are sent to Groq.
          </li>
          <li>
            When the AI interviewer is on, the problem, your code and the chat messages with the
            interviewer are sent to OpenAI.
          </li>
          <li>
            If you import a LeetCode problem, the server fetches it from leetcode.com, may send it
            to Groq to write test cases, and saves it in the database.
          </li>
          <li>Pages request fonts from Google Fonts, which sends your IP address to Google.</li>
        </LegalList>
        <p>Each of these services handles the data under its own privacy policy.</p>
      </LegalSection>

      <LegalSection title="Logs and rate limits">
        <p>
          The server uses your IP address for rate limits, and its logs record it for security and
          debugging. Outside of development, CodeShare's own logs record room codes as hashes. The
          hosting provider's request logs can still show them. Server logs are kept for{" "}
          {LOG_RETENTION_NOTE}.
        </p>
      </LegalSection>

      <LegalSection title="Browser storage">
        <p>
          Session storage, cleared when you close the tab, holds your display name and 2 room
          tokens: 1 to rejoin after a disconnect and 1 to sync the editor. Local storage keeps your
          panel layout. CodeShare uses no analytics or advertising trackers.
        </p>
        <p>
          When the site is invite only, a cookie keeps your invite session for 30 days by default.
          The server saves the session in the database and logs your invite's label when you sign
          in.
        </p>
      </LegalSection>

      <LegalSection title="Status page">
        <p>
          The public <InlineLink to="/status">status page</InlineLink> shows totals such as active
          rooms, code runs and response times. They don't identify anyone. The database keeps these
          totals for 7 days.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
