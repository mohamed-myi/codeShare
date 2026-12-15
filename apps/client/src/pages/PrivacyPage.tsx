import { InlineLink, LegalList, LegalPage, LegalSection } from "../components/legal/LegalPage.tsx";
import { usePageTitle } from "../hooks/usePageTitle.ts";
import { LOG_RETENTION_NOTE } from "../lib/siteConfig.ts";

export function PrivacyPage() {
  usePageTitle("Privacy");
  return (
    <LegalPage title="Privacy">
      <LegalSection title="No accounts">
        <p>
          CodeShare has no accounts. You enter a display name for each room. The server keeps it
          with the room until the room is deleted. If you message the AI interviewer, your display
          name is written to the server logs.
        </p>
      </LegalSection>

      <LegalSection title="Rooms and code">
        <p>
          Rooms and the code typed in them are kept in Redis Cloud, a hosted database service, so a
          server restart doesn't end a room. By default, a room and everything in it are deleted
          within about 1 hour after the last person leaves. A room that no one joins is deleted
          within about 1 hour after it's created. CodeShare doesn't keep your code after the room is
          deleted.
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
          <li>
            Rooms, with your display name and code, are kept in Redis Cloud, a hosted database
            service.
          </li>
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
          Session storage holds your display name. It also keeps your problem search and filters for
          each room, along with one token to rejoin and one to sync the editor. Closing the tab
          clears this data. Local storage keeps your theme and selected results tab. CodeShare uses
          no analytics or advertising trackers.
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
