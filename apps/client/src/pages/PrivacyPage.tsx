import { InlineLink, LegalList, LegalPage, LegalSection } from "../components/legal/LegalPage.tsx";

export function PrivacyPage() {
  return (
    <LegalPage title="Privacy">
      <LegalSection title="No accounts">
        <p>
          CodeShare has no accounts. You enter a display name for each room you create or join. The
          server keeps it in memory with the room and doesn't save it to the database. If you send a
          message to the AI interviewer, your display name is written to the server logs.
        </p>
      </LegalSection>

      <LegalSection title="Rooms and code">
        <p>
          Rooms and the code typed in them are only kept in server memory. By default, a room is
          deleted once no one is connected and it has had no activity for 30 minutes. A server
          restart ends every room. Your code isn't saved to the database.
        </p>
      </LegalSection>

      <LegalSection title="Services that receive your code">
        <LegalList>
          <li>
            Run and Submit send your code and the test cases to Judge0, a third-party code execution
            service reached through RapidAPI.
          </li>
          <li>
            If AI hints are turned on and a problem has no stored hints left, a hint request sends
            the problem, your code without comments and the earlier hints to Groq.
          </li>
          <li>
            When the AI interviewer is on, the problem, your code and the chat messages with the
            interviewer are sent to OpenAI.
          </li>
          <li>
            If you import a LeetCode problem, the server fetches it from leetcode.com, may send it
            to Groq to write test cases, and saves it in the database.
          </li>
        </LegalList>
      </LegalSection>

      <LegalSection title="Logs and rate limits">
        <p>
          The server uses your IP address to apply rate limits, and its logs record IP addresses for
          security and debugging. Outside of development, the logs record room codes as hashes.
        </p>
      </LegalSection>

      <LegalSection title="Browser storage">
        <p>
          Session storage, which your browser clears when you close the tab, holds your display name
          and 2 room tokens: 1 to rejoin after a disconnect and 1 to sync the editor. Local storage
          keeps your panel layout. When the site is invite only, a cookie keeps your invite session
          for 30 days by default. CodeShare uses no analytics or advertising trackers.
        </p>
      </LegalSection>

      <LegalSection title="Status page">
        <p>
          The public <InlineLink to="/status">status page</InlineLink> shows totals such as active
          rooms, code runs and response times. They don't identify anyone. The server saves these
          totals in the database and deletes them after 7 days.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
