# Architecture

CodeShare is a Node.js server and one React client. The server keeps every active room in a room store, in the process by default or in Redis so several instances share it. It keeps a copy of each room's code, and is the only part that talks to the database and to outside services. PostgreSQL stores problems and other long-lived data. Judge0 runs the code.

```mermaid
graph LR
  Client["React client<br/>Monaco + Yjs"]
  subgraph Server["Fastify server"]
    REST["REST API"]
    SIO["Socket.io<br/>/ws/socket"]
    YJS["Yjs sync<br/>/ws/yjs"]
    Rooms["Room store"]
  end
  Client -- HTTP --> REST
  Client -- room events --> SIO
  Client -- code edits --> YJS
  SIO --> Rooms
  YJS --> Rooms
  Server --> PG[(PostgreSQL)]
  Server --> Redis[(Redis, optional)]
  Server --> Judge0
  Server --> LLM["Groq / OpenAI"]
```

## Workspaces

| Workspace | Path | Purpose |
|-----------|------|---------|
| `@codeshare/shared` | `packages/shared` | Types, enums, limits, Socket.io event names, Zod schemas |
| `@codeshare/db` | `packages/db` | Connection pool, repositories, SQL migrations, seed data |
| `@codeshare/server` | `apps/server` | HTTP API, WebSockets, room state, calls to outside services |
| `@codeshare/client` | `apps/client` | The React app |
| `codeshare-load-tests` | `load-tests` | Load test scenarios |

Dependencies go one way: `shared` is used by `db`, `server` and `client`, and `db` is used by `server`. Packages never import from the apps.

## Two WebSocket channels

The client opens two connections to the same server:

- `/ws/yjs` carries code edits, cursors and selections as binary Yjs updates.
- `/ws/socket` carries room events as JSON over Socket.io: joins, problem changes, run results, hints, interviewer messages.

The split keeps each protocol simple. Yjs merges concurrent edits without a central lock, and Socket.io gives named events and rooms for everything else. One HTTP `upgrade` handler routes each connection by path (`apps/server/src/ws/upgrade.ts`).

Socket.io only uses the websocket transport, on the client and the server. HTTP long-polling sends each request of a session separately, and Cloud Run doesn't route them all to one instance.

Code is never sent in a Socket.io event. The server keeps its own Yjs document for each room and reads the code from it when it runs a solution or builds an LLM prompt. A client can't run code that differs from what both people see.

## Rooms

- A room has a 6-letter code (`abc-xyz`), a mode, and at most 2 users.
- Collaboration mode has two peers with equal rights. Interview mode has an interviewer and a candidate. Only the interviewer can pick or import a problem, reveal the solution, and turn on or end the AI interviewer. Hints are off.
- The solution text leaves the server only in `solution:revealed` and in a join's `problem:loaded` (its top-level `solution`), and only after the interviewer showed the current problem's solution. The room stores that problem's id in `solutionShownProblemId`, room state says `isSolutionShown`, and a switch clears it, so the button reads "Solution shown" and a reload shows the text again. A refused reveal answers with `event:rejected`, and only the candidate gets the reveal notice. Other problem loads and `GET /api/problems/:id` carry the public problem (`PublicProblem`, `PublicProblemDetail`), which has `hasSolution` in place of the text (`apps/server/src/lib/publicProblem.ts`). The AI prompts never include it.
- The room store holds all rooms. Room state includes the users, the selected problem, custom test cases, and the counters for runs, hints and imports. With `STATE_STORE=memory`, `MemoryRoomStore` keeps them in the process and hands out copies only. With `STATE_STORE=redis`, `RedisRoomStore` keeps them in Redis. The store is built once at startup (`apps/server/src/lib/roomRuntime.ts`).
- A user who disconnects without Leave room has 5 minutes to come back with a reconnect token. After that the slot is freed. Leave room frees the slot at once (see `room:leave` below).
- A room with no connected users is destroyed after 30 minutes without activity.
- The tab keeps reconnect and Yjs tokens in session storage under separate keys for each room. A successful leave clears only that room’s keys. The Yjs channel needs a per-room token that the server gives out on join and rotates when a user leaves.

Each socket event passes a middleware first (`apps/server/src/middleware/authMiddleware.ts`). It drops events from sockets that aren't in the room, checks the role, and checks that the room is in a state that allows the event.

The room lifecycle code reads rooms through `RoomStore` (`apps/server/src/models/RoomStore.ts`) and changes them only inside `store.update`. This covers join, reconnect, disconnect, grace expiry, idle cleanup, the room routes, the auth middleware and the Yjs token check. The changes themselves are pure functions in `apps/server/src/models/roomLifecycle.ts`. Before it accepts a Yjs WebSocket, the upgrade handler checks the origin and the private access cookie (403), then the room and token (401, or 503 when the store fails). A failed disconnect write, or a failed undo of a join whose socket closed mid-join, is retried a few times. If it still fails, the user's own reconnect token can take the seat back once their old socket is gone. In case the reply with a new reconnect token was lost, the token it replaced works once more, only while the user is disconnected and for 60 seconds after the rotation. Grace periods and hint consent timeouts are deadlines in the deadline scheduler, so any instance can end them. The idle sweep pages through the room codes and removes a room only when a fresh read is still idle.

### Rooms on several instances

With `STATE_STORE=redis`, every instance reads and writes the same rooms, so a restart doesn't end a room:

- Each process has an instance id and a heartbeat key in Redis. The heartbeat starts before the server accepts sockets. `/api/ready` needs a beat that landed less than the key's TTL minus a command deadline ago, so 1 failed beat changes nothing. A joined user records the instance that holds their socket only if the last beat is younger than the TTL minus the store's update budget and 2 command deadlines, since the last attempt can start at the end of the budget and then read and write. The join checks this right before its write, after it reads the other instances. The heartbeat measures time with a monotonic clock, so a wall clock step can't hide a lapse.
- A reconnect token takes the seat of a user still marked connected only when that user's instance is dead, which means its heartbeat key expired. It never does so when the heartbeat can't be read.
- The idle sweep marks the users of dead instances disconnected, tells the rest of the room and starts a grace deadline for each one. Any instance removes them when it ends. Normal idle rules then remove the room. The sweep reads each owner's heartbeat after it reads the room, and reuses only an "alive" result within one sweep. It releases only the seats its read saw, held by the same socket and instance, so a user who took the seat back after a lapse keeps it.
- The idle sweep also ends any grace period that is past its end with no deadline, such as after a failed schedule, in both store modes. It runs the grace deadline's handler, so only 1 instance removes the user.
- If a beat lands a TTL or more after the last one, peers may have released this instance's users. The instance then closes the transport of every local Socket.io and editor connection, so each client reconnects and takes its seat back with its reconnect token. A seated socket whose user record is gone, or bound to another instance, gets the same treatment on its next event.
- About once a minute, an instance refreshes the TTL of each room it holds a Socket.io socket or a Yjs editor connection for.
- A room destroy goes out on the room bus. Each instance sends its sockets for the room a `room:closed` event (and the older "This room has closed." rejection), disconnects them, frees the Yjs document, and cancels the room's timers and deadlines. The client stops reconnecting, closes its editor connection and shows the reason with a link to the home page.
- On a graceful shutdown, an instance marks its own users disconnected, tells the rest of the room, and starts their grace deadlines before the scheduler stops. Each client then reconnects to another instance and takes its seat back. The instance waits up to 1 second for the room and hint cleanup that closing its connections starts. Then it deletes its heartbeat key and closes Redis last. The whole shutdown fits an 8-second budget, because Cloud Run sends SIGKILL 10 seconds after SIGTERM. Each step has its own time bound, and the bounds are listed in `SHUTDOWN_STEP_BOUNDS_MS` in `apps/server/src/lib/gracefulShutdown.ts`. It keeps the rooms. With `memory`, a shutdown ends every room as before.
- A store error (`RoomStateInvalidError`, `RoomSchemaTooNewError`, `RoomUpdateConflictError` or `RoomStoreUnavailableError`) sends an error event to the requester.
- Events from different instances can reach a client out of order. Each full room state (`room:sync`) carries `stateVersion`, the store version of the room it was read from. The room given to an `update` mutator already has the version it is saved with. Handlers wrap a mutator in `committed()` (`apps/server/src/lib/stateVersion.ts`) and send single-field events that follow a commit with its version: joins and leaves, problem loads, import status, hint prompts, denials, results and errors, run events, added test cases, token rotation, and the interviewer state on a disable or reset. A first solution reveal carries the version of the commit that records it. A repeat for the problem already shown commits nothing, goes to the requester only and carries the version it read. `interview:ended` and `interview:target:changed` carry the version of the end or target commit. A join's `interviewer:history` carries the version of the room state the join read. Events that always follow a commit go through `emitVersioned()`, whose payload type requires the version, and `stateVersionEmits.test.ts` fails on any other send of them. One exception: a claim refusal because another run is active is sent with no version, since it changes no run state (see "Running code"). `sendHintError` and the room import status helper, whose events only sometimes follow a commit, take a required `stateVersion` key that is `undefined` when no commit came first.
- The client keeps 1 order per room session (`apps/client/src/providers/roomStateOrder.ts`), for 1 room code and creation time. It records the version that last set each full state field. A full state applies every field that no newer event set, so it's dropped whole only when all its fields are newer. Joins, leaves, problem loads, hint request events, run events and a versioned interviewer state that are older than a field they set don't apply. An older problem load still fills in the problem detail when it's for the problem shown, an older delivered hint moves the phone tab and is announced but changes no list (the newer state already holds its text), an older error still reports its message, and an older run result its result unless the problem shown changed after it. A problem load at a version already applied resets nothing, since it's the join's own problem and not a switch. A test case older than the last full list is skipped, and newer ones are kept through an older list or a switch. An interviewer state without a version, from the runner, never turns the interviewer on or off; each change to it comes with a versioned full state. A denial produces an informational notice and only clears a pending request if the denial is current. Hint chunks, interviewer messages, scorecards and other events without a version apply as they arrive. The order starts over only when the room was created again, so joining the same room again keeps the newest versions.

## Running code

1. A user sends `code:run` or `code:submit`. The room is locked so only one execution runs at a time.
2. The server reads the code from its Yjs document and loads the test cases from the database.
3. `ExecutionService` builds one Python script, called the harness, that holds the user's code and all test cases.
4. Judge0 runs the script. The harness prints its results between two marker lines, and it writes to a saved copy of stdout, so `print` calls in user code can't corrupt the results.
5. The server validates the output and sends `execution:result` or `execution:error` to the room. One of the two is always sent, so the client is never left locked.

A run loses its claim when the problem changes, when the same problem is selected again, when another run takes over a stale claim, or when the claim goes stale. A stale claim can't be renewed or finished. The run then sends only an `api_error` that says why, never its own output, and it doesn't call Judge0 if it hasn't yet. While a newer run holds the room, that error goes to the requester only with `isRunStillActive: true`, and the client keeps its lock. Otherwise it goes to the room.

The server renews the claim on a timer while the run waits for a Judge0 slot and while it runs: every 10 seconds, or 3 times per stale window when the window is shorter. It renews once more at the Judge0 slot. The timer stops when the run ends. A renewal that fails in the room store ends the run with an `api_error` to the room.

`execution:started`, room sync during a run and `execution:renewed` carry `executionStaleInMs`, the time left before the claim goes stale. The server sends `execution:renewed` after each renewal. The client sets a timer from the latest value, so it unlocks itself if the instance running the code stops.

`execution:started` also carries `startedBy`, the starter's display name from the room. Room state carries `executionStartedBy` (`{ displayName, executionType }`), set with the claim and cleared with it, so a person who joins during a run sees who started it.

A run that ends with the runner error (`runner_unavailable`) doesn't count toward the room's runs: the room run is given back in the store write that ends the run. When that write fails, or the claim goes stale, the run stays counted. The site's daily run isn't given back. While the Judge0 breaker on the instance would refuse the call (open, or half open with its trial call running), the run ends with the runner error before it uses a daily run, and Judge0 isn't called.

A run pressed while another run in the room is active is refused with the starter's name ("Alex is already running the code." or "Alex is already submitting the code."), or "Execution already in progress." when the room doesn't know the starter. The auth middleware sends it as `event:rejected`. When 2 presses race and the claim refuses the later one, the server sends `execution:error` to the refused person only, with `isRunStillActive: true` and no `stateVersion`, because the refusal changes no run state. The client keeps its lock, and the starter's `execution:started` still applies, even when it arrives after the refusal.

A real problem pick sends `problem:loaded` with `pickedBy`, `isSwitch` and `isEditorReset`. The load a join, reload or reconnect gets has none of them, so clients only show a notice for a real pick. It carries the shown solution in `solution` when room state says `isSolutionShown` for its problem; a pick never does. `room:leave` (Leave room) and a grace period that ends send `user:departed` with the display name to the others, once per leave. `user:left` still means only that a socket disconnected.

`room:leave` removes the user on that socket from the room at once and rotates the Yjs token, so the seat is free and the old token stops working. The others get `user:departed` and `yjs:token:rotated`, and a pending hint from or to the leaver is cleared. Every `room:leave` gets an ack: `{ ok: true }` after the removal, or for a repeat on a socket whose leave is recorded, and `{ ok: false }` when no user is seated on the socket, the socket has no room, or the store fails (the room is then unchanged). From the moment the leave starts, the auth middleware drops every other event from that socket with no reply (`socket_left_room`), and clears that mark when the leave fails. The later disconnect finds no user, so no grace period starts. An emptied room stays until the idle sweep, timed from the leave. Rooms an older release stored with `hasLeft: true` on a user still free that seat at the end of the grace period, with no second `user:departed`.

Interview rooms keep a timer in room state: `interviewStartedAt` (set by the first pick), `interviewEndedAt` (set by End interview, with or without the AI interviewer), `interviewTargetMinutes` and `interviewElapsedMs`. The server measures the elapsed time each time it builds room state, and freezes it at the end, so a reload, a late join or a wrong client clock shows the same time. The interviewer sets the target with `interview:target:set` (`{ minutes }`, 5 to 180) until the end. The auth middleware rejects it from a candidate or in a Collaboration room with `event:rejected`; the handler rejects an invalid payload or a target after the end the same way. When End stops the timer, the server sends `interview:ended` (`{ endedBy, stateVersion }`) once to the whole room. When it accepts a target, it sends `interview:target:changed` (`{ minutes, setBy, stateVersion }`) once to the others. Both are notices only: `room:sync` carries the end and the target.

Run uses the visible test cases plus the room's custom cases and returns a result per case. Submit uses all cases and returns the pass count and the first failure only, so hidden cases stay hidden.

Python is the only supported language. Adding a language means a new harness, new boilerplate rows, and a Judge0 language id.

## Hints

Hints are available in Collaboration rooms. A solo participant gets a hint immediately. With two participants, both must agree. The partner has 30 seconds by default to approve a request. The server sets the window with `ROOM_HINT_CONSENT_MS` and gives the joining socket the duration in `hintConsentSeconds`. Room state reports the time left in `hintRequestExpiresInMs`. A decline and an expired request have distinct notices. A disconnect or leave cancels the pending request. The number of hints depends on difficulty (1 for easy, 2 for medium, 3 for hard). Hints stored in the database are used first. An LLM fallback through Groq exists behind `ENABLE_LLM_HINT_FALLBACK` and streams the answer in chunks. The chunks of 1 AI hint add up to at most `MAX_LLM_HINT_CHARS`; the server reads up to twice that for the full-solution check. Every room state carries `hintTexts`, the text of each hint delivered for the current problem in delivery order (from the stored `hintHistory`, which a switch empties), so a reload, reconnect or late join shows every hint under its label "Hint N". The client keeps a streaming AI hint apart from the list and drops it on `hint:error`. Only a live `hint:done` fills the Solver's polite announcement region and moves the phone layout to the Problem tab (an AI hint moves it at its first chunk); room state does neither.

## Problems

Problems, test cases, boilerplate and hints are seeded from `packages/db/src/seeds/data`. The seed assigns each curated slug its position in the NeetCode 150 list from `neetcode-gh/leetcode`, sampled on 2026-12-13. Migration 009 sets the same positions on existing curated rows, including archived rows. The API sorts by position, then category and title for unnumbered imports. The client groups problems by category and keeps their numbers when filtering. The Solver shows only visible cases as examples, in starter parameter order.

A LeetCode import feature exists behind `ENABLE_PROBLEM_IMPORT`. It only accepts `leetcode.com` problem URLs, stores the result as a `user_submitted` problem, and keeps the source URL for attribution.

## AI interviewer

Each room can turn on an interviewer agent (`apps/server/src/services/interviewer`). It needs `OPENAI_API_KEY`.

- The agent watches the room's Yjs document on the server. Rules in `triggerEngine.ts` decide **when** it speaks: code written before an approach was given, many small edits in one place, a pause after a large change, a long idle period, a failed run, or a solved problem.
- The model decides **what** it says, and it can choose to say nothing. A reply can point at a line, which the client highlights.
- A cooldown and a per-room cap limit how often it speaks. Turning the interviewer off and on or switching problems doesn't reset them. A daily cap limits total LLM calls.
- Ending an interview with the AI on requests a scorecard. With the AI off, End stops the timer without a scorecard. In Interview mode the duration covers the room timer across all problems. Collaboration uses the current AI session’s duration. Correctness covers the last problem, and `problemCount` includes the scored problem and distinct non-legacy problem ids in the transcript. A room gets at most 3 scorecards (`INTERVIEWER_MAX_SCORECARDS_PER_ROOM`). Correctness is computed from the run and submit history. The model scores complexity, code quality, edge cases and communication. After the scorecard the session ends. A problem switch while the scorecard is made waits for it. A new session starts when the room switches to another problem, and it keeps the transcript. In an interview room no new session starts after the end: turning the interviewer on is refused, a pick leaves the closed session ended, and a message or End gets "The interview has ended.". A session that is still open after the end, such as one reopened by a failed scorecard, stays on its problem, so a retried End scores it. A stored message from before problem ids were kept gets the armed problem, or `legacy` when none is armed. Turning the interviewer off clears it. A join with the interviewer on gets `interviewer:history` on its socket only: the current session's transcript, its phase ("wrapped" while the session ended or a scorecard is made) and the room's last scorecard. It is sent in its own step after the problem load, so a missing problem or no pick doesn't stop it, and a failed read is logged and sends nothing. It applies only the stored state of the room's running session, or of the ended session the next one takes over (the `sessionToRun` rule), so after Turn off a join never gets the old chat or scorecard, also after a later Start. It opens no dialog, raises no unread count and isn't announced. On its own `user:joined` the client clears the chat and the last scorecard, then merges the history by message id. A live scorecard received after that join takes precedence over the history. The room sync tells a joining client that a scorecard is being made or that the session ended. A message or End sent then gets the pending state or an error. The pending flag is cleared before the room hears the outcome, and it counts as stale after the OpenAI timeout plus a margin. Each attempt puts its own id in the flag, and only the write that clears it sends the error.

Each room has at most 1 runner across instances:

- Handlers never call the agent. They send events on the room bus: `interviewer_start`, `interviewer_stop`, `interviewer_end`, `interviewer_user_message`, `execution_result` and `custom_test_added`. A runner that shuts down sends `interviewer_handover`.
- Each instance has a supervisor (`InterviewerSupervisor.ts`). The instance that holds the room's lease runs the agent and handles the events. An instance with sockets in the room takes a free lease on a bus event or on its sweep, every 5 seconds.
- The lease lasts 15 seconds and the runner renews it every 5 seconds. A runner that fails to renew stops and says nothing more.
- The agent's state (transcript, phase, run history, edit signals, scorecard step) is saved before every emit, with a check that the runner still holds the lease. A runner that lost its lease can't write or emit. Budgets stay on the room and change only through `store.update`. An intervention is spent before the LLM call, so a takeover never repeats a call. The worst case is 1 lost reply.
- A new runner loads the saved state and continues without a second greeting. A scorecard is saved before it's sent, and marked sent only after. A new runner sends a saved scorecard that wasn't marked sent. A scorecard that was still being made counts as failed: the new runner tells the room, and its slot stays spent. The new runner also clears a pending flag left by a runner that stopped during its reservation.
- Every interviewer error, and every rejected interviewer request, clears the client's wait for a scorecard, so End works again.
- Shutdown saves the state and frees the lease before Redis closes, so another instance takes over at once. A crashed instance's lease expires, and an instance with sockets in the room takes over on its next sweep. When Redis is down, the interview pauses and each instance tells its own sockets once that the interviewer is unavailable. That includes rooms it hasn't read yet. It skips rooms it last read without an interview.
- When this instance's heartbeat lapses, each runner here renews its lease at once and holds its next event until Redis answers. A runner whose lease was taken stops before it calls the model.
- When a room is destroyed, the instance that removed it deletes the interviewer's state and lease. Every instance stops its own runner when the destroy notice arrives or when it finds the room gone.
- Saved state that fails validation turns the interviewer off and tells the room.
- The room runtime (`apps/server/src/lib/roomRuntime.ts`) builds the interviewer's store, lease and bus from `STATE_STORE`, like the room store and the deadline scheduler. With memory rooms, the same code runs with an in-process bus and store.

## Metrics and status

`apps/server/src/lib/metrics` is a small in-process registry of counters, gauges and latency histograms. Each server instance has a random id, and its sampler writes one row per minute to `metrics_snapshots` under that id. It deletes rows older than 7 days.

- `GET /api/status` returns live values, the state of each outside dependency, daily counters, and 24 hours of history. The runner’s access state and the Runs today counter come from the shared reliability store. Runs today counts quota use since midnight UTC. Each instance reports its own circuit breaker and the remaining live metrics. Any unavailable or recovering dependency degrades the status. The history combines the rows of all instances for each minute. Each instance caches it for one sample interval, and it serves its own in-memory history when the database read fails or takes more than 1 second. The `/status` page shows it.
- `GET /metrics` returns the registry in Prometheus text format.
- `GET /api/live`, `/api/ready` and `/api/health` are for probes. Judge0 availability affects health and status. Readiness is independent of Judge0. Outside development the server checks access once via `GET /about` without delaying startup or consuming a run. A 401 or 403 on a check or submission records rejected access until a successful 2xx response on any instance.

The status page and `GET /api/status` are public, also when private access is on. `GET /metrics` needs `METRICS_AUTH_TOKEN`: without it the route answers 404, and with it a request must send `Authorization: Bearer <token>` or it gets 401. The invite cookie doesn't apply to `/metrics`, and it keeps the status rate limit.

## Protection and limits

| Layer | What it does |
|-------|--------------|
| Input validation | Zod schemas check every HTTP body, socket payload and environment variable |
| Origin check | WebSocket and Socket.io handshakes must come from an allowed origin or from the server's own origin |
| IP rate limits | Limits on room creation, joins, connections, imports, logins, interviewer messages, and interviewer toggles and ends |
| Room limits | 20 executions (runs that end with the runner error don't count), 3 imports, 10 custom test cases and 3 interviewer scorecards per room |
| Daily quotas | Global caps on Judge0 runs, imports and LLM calls |
| In-flight limits | A small queue caps concurrent calls to Judge0, the importer and the LLMs |
| Circuit breakers | Calls to Judge0, Groq and OpenAI stop for a short time after repeated failures |
| Private access | With `ENABLE_PRIVATE_ACCESS=true`, protected API routes and WebSockets need an invite session cookie. Access endpoints, status and health probes remain public. |

If the access store fails, protected HTTP requests receive 503 and new socket connections receive `unavailable`. Existing sockets stay connected, but their events are refused until the store recovers. Expired access returns the browser to the invite form at its current URL.

Rate limits and daily quotas go through a reliability store (`apps/server/src/lib/reliabilityStore.ts`). It runs in memory by default. With `STATE_STORE=redis` the counts are kept in Redis, so they survive restarts and are shared between instances. This includes the HTTP route limits.

The client IP for limits and logs comes from `extractClientIp` in `apps/server/src/lib/networkSecurity.ts`. It uses the peer address unless a proxy is trusted. With `TRUSTED_PROXY_HOPS=N`, it takes the Nth `X-Forwarded-For` entry from the right. With `TRUSTED_PROXY_IPS`, it reads the header from the right when the peer is a listed proxy. It never uses the first entry, because the client controls it. If the chosen entry isn't a valid IP, it uses the peer address. Rate limits key IPv6 clients by their /64, and logs keep the full address.

## Shared state in Redis

`STATE_STORE` picks where state shared between instances lives: `memory` (default) or `redis`. With `redis`, the server opens two clients at startup (`apps/server/src/lib/redis/clients.ts`): one for commands and one for subscriptions. It exits if Redis isn't ready within 3 times `REDIS_CONNECT_TIMEOUT_MS`. Every key and channel starts with `REDIS_KEY_PREFIX` (default `codeshare:`).

Redis must be 1 shard, because the Lua scripts touch several keys without hash tags. It must not evict keys (`noeviction`), because rooms, deadlines and leases live only there. On Cloud Run, Redis is an external Redis Cloud database reached over the internet with TLS (`rediss://`). In production, the server refuses a cleartext `redis://` URL unless it names a local or private host. See [External Redis](development.md#external-redis).

Each client sends a PING every 30 seconds, with the command deadline. Node doesn't apply TCP keepalive to TLS sockets, and Cloud Run closes egress connections that are idle for 20 minutes (10 through the VPC). The PING keeps the connection open. A write to a connection that was reset fails, and the client reconnects with backoff. A link that drops packets with no reset never fails a write, so a PING with no reply in time logs `redis_connection_unresponsive`, and the client drops the connection and connects again. Before that, it reads any reply that is already waiting. A deadline that fires late, because the process was stalled or had no CPU, doesn't count, and the next PING decides. Either way, the subscriber then subscribes to its channels again.

The clients are shared by:

- The reliability store.
- The Socket.io Redis adapter, so `io.to(room).emit` reaches sockets on every instance.
- The room bus (`apps/server/src/lib/roomBus.ts`), a typed publish and subscribe channel for server-to-server room events. Each message is validated with Zod when it arrives, and invalid messages are dropped with a warning. With `memory`, the bus stays in the process.
- The deadline scheduler (`apps/server/src/lib/deadlines`). It keeps timed room events, such as the end of a grace period, in a sorted set, so any instance can fire them. Delivery is at least once, so a handler re-checks the room state before it acts. `setupSocketIO` starts it with a handler for every deadline kind (`apps/server/src/handlers/roomDeadlines.ts`). It uses Redis exactly when the room store does, because an instance that claims a deadline must be able to read its room. The room runtime builds both from `STATE_STORE`. In memory mode, the scheduler uses one timer per deadline in the process.
- The Yjs documents, described below.
- The AI interviewer, described above. Its state is JSON at `interviewer:{code}` (at most 2 MiB, with the room’s TTL, refreshed while the room is held even after scoring). Its lease is at `interviewer-lease:{code}`. Renew, release, save and end are Lua scripts that check the lease token. When the session ends, the lease is freed and the state stays for the next session's transcript. A runner that is turned off deletes both keys. The instance that destroys the room deletes them once.

When Redis is down, the clients log a `redis_client_error` event and reconnect with backoff. Commands fail at once while the client is disconnected. Every Redis call goes through `withDeadline` (`apps/server/src/lib/redis/deadline.ts`), so a caller waits at most 1 second for a reply and then gets a `RedisDeadlineError`. The late command stays queued and may still run on Redis. New code that calls Redis should use the same wrapper with `RedisClients.commandTimeoutMs`. Socket.io still delivers to sockets on the same instance. A room bus publish logs the failure and resolves `false`. If a room bus unsubscribe fails during an outage, it's sent again when the subscriber reconnects.

### Changing the room schema

The Redis room store (`apps/server/src/models/RedisRoomStore.ts`) keeps each room as a hash with `version`, `schema` and `data` (the room JSON). During a rolling deploy, 2 releases read and write the same rooms, so a room schema change has to work in both directions:

- Add a field with a default for when it's absent. Every field added after schema version 1 needs one, because rooms written before the change don't have it.
- Widen an enum or loosen a limit 1 release before any writer uses the new value. An older release rejects a value it doesn't accept with `RoomStateInvalidError` and keeps the room until its TTL ends.
- Don't remove or rename a field in one step. An older release keeps the room and user fields it doesn't know and writes them back unchanged, but it can't fill a field that was renamed.
- A new field inside a nested object (`pendingHintRequest` or a `customTestCases` item) needs a `ROOM_SCHEMA_VERSION` bump. An older release drops keys it doesn't know in those objects when it writes the room.
- Bump `ROOM_SCHEMA_VERSION` (`apps/server/src/models/roomSerialization.ts`) only for a change old code can't read. An older release rejects a room with a higher schema version with `RoomSchemaTooNewError` and never overwrites it. It checks the schema version first, so it never deletes a value in a newer layout.

The store deletes a stored value only for damage no release writes: a key that isn't a hash, a missing field, a bad version, or data that isn't JSON.

### Yjs documents

With `memory`, each room's Yjs document lives in the process. With `redis` (`apps/server/src/ws/yjsRedisReplication.ts`), each instance keeps its own copy of the document and shares it:

- Updates go out as binary on `{prefix}ydoc:{code}:u`, and cursors on `{prefix}ydoc:{code}:a`. Each message carries the sender's instance id. An instance ignores its own messages and never sends on what it receives.
- A load subscribes first, then reads the snapshot, then asks the other instances for their state and waits up to one command timeout for the replies. Messages from a client wait in a bounded buffer until the load ends.
- The snapshot `{prefix}ydoc:{code}` is a hash with a version. A save reads it, merges, and writes only if the version didn't change. It runs 1 second after a local edit (at most 5 seconds), 5 seconds after an edit from another instance, when the last local client leaves, before an idle document is freed after 10 seconds, and on shutdown. Its TTL matches the room key's backstop.
- A merged document over the size limit isn't saved. It stays loaded while it's in use, and an idle one is freed after 3 tries. While it hasn't changed since a rejected save, a client leaving doesn't read Redis again.
- A problem switch writes the boilerplate under the lease `{prefix}switch:{code}`, so it appears once. If the write fails twice, the room's `isEditorResetPending` is set. Until `editor:reset` or a later switch resets the editor, Run and Submit are rejected with `editor_reset_pending`.
- Destroying a room deletes the snapshot and tells the other instances to free their copy.
- Cursors from an instance that sends no cursor update for 30 seconds are removed.
- If a publish fails, local clients keep working and the room resyncs when Redis answers. If a load fails, the socket closes with code 1013 so the client tries again.

## Running on more than one instance

Give every instance `STATE_STORE=redis` and the same `REDIS_URL` and `REDIS_KEY_PREFIX`. Any instance can take any connection, so the load balancer needs no sticky sessions. The heartbeat, the repair of a dead instance's users and the shutdown handoff are in [Rooms on several instances](#rooms-on-several-instances). The deadline scheduler and the shared Yjs document are in [Shared state in Redis](#shared-state-in-redis).

### What lives in Redis

Every name starts with `REDIS_KEY_PREFIX`.

| Key or channel | Holds | Lifetime |
|----------------|-------|----------|
| `room:{code}` | The room hash (`version`, `schema`, `data`) | 2 × `ROOM_IDLE_TTL_MS` + `ROOM_SWEEP_INTERVAL_MS` after the last write or refresh, 61 minutes by default |
| `room-index` | Room codes scored by expiry, for listing and the room cap | Same as a room |
| `instance:{id}` | 1 instance's heartbeat | 15 seconds, renewed every 5 seconds. Deleted on a graceful shutdown |
| `deadlines`, `deadlines:meta` | Every deadline by due time, and each one's first due time and claim count | No TTL. An entry goes when it fires or is cancelled |
| `deadlines:room:{code}` | A room's deadlines, so a destroy can cancel them | No TTL. Removed with the room |
| `ydoc:{code}` | The room's Yjs snapshot and its version | Same as a room |
| `switch:{code}` | The lease for a problem switch's boilerplate write | 12 Redis command timeouts, 12 seconds by default |
| `interviewer:{code}` | The AI interviewer's state: transcript, phase, run history, scorecard step and the room's last scorecard | Same as a room, refreshed on saves and room keep-alives |
| `interviewer-lease:{code}` | The instance that runs the room's interviewer | 15 seconds, renewed every 5 seconds. Freed on a graceful shutdown and when a session ends |
| `runner:access` | Last confirmed Judge0 access decision and ISO timestamp | No expiry. A later decision replaces it. |
| Rate limit and quota counters | Counts for 1 window | The rest of the window |
| Channels `socket.io`, `room:{code}`, `room-notices`, `ydoc:{code}:u`, `ydoc:{code}:a` | Socket.io adapter, room bus, Yjs updates and cursors | Publish and subscribe only |

### When an instance stops

- **SIGTERM.** The instance hands its users off as described above. Their clients reconnect to another instance and take their seats back at once. The shutdown ends inside its 8-second budget, and a force timer exits the process when the budget runs out.
- **Crash.** Users on other instances stay connected. A reconnect token takes a seat held by the dead instance only after its heartbeat key expires, up to 15 seconds after its last beat. Until then, the join is refused with the code `session_active` (`JOIN_REJECTION_CODES` in `@codeshare/shared`). The browser client shows "Reconnecting to the room..." and sends the join again with the same token every 2 to 3 seconds, for up to 30 seconds (`apps/client/src/providers/joinRetry.ts`). The seat comes back at the first retry after the key expires: 10 to 18 seconds after the crash with the defaults. Refused retries for a token that matches a connected user don't count toward the join limit, up to 30 per token every 5 minutes. Every other join attempt counts. The idle sweep then releases the dead instance's users who didn't come back and starts their grace deadlines.
- In both cases, a user who doesn't come back is removed when the grace period ends, and the other user is told once.
- **The AI interviewer.** Each room's interviewer runs on 1 instance: the one that holds its lease. That runner saves the state before each message it sends. On SIGTERM it saves, frees the lease and tells the other instances, so one with sockets in the room takes over at once. After a crash, the lease expires within 15 seconds, and the next sweep, every 5 seconds, takes it over. The new runner loads the transcript and the used budget and doesn't greet again. Users see a short pause. A reply that was being made is lost, and a scorecard that was being made fails with an error, so End works again.

### Rolling deploys

- Run every release with the same Redis settings. A `memory` instance next to `redis` instances keeps its own rooms.
- Stop instances with SIGTERM and allow at least 8 seconds, the shutdown budget. Cloud Run allows 10. A SIGKILL keeps the rooms, but its users wait for the heartbeat TTL.
- Change the room schema as [Changing the room schema](#changing-the-room-schema) describes, so 2 releases can share rooms.
- Send traffic to a new instance only after `/api/ready` answers 200.

`pnpm test:multi-instance` checks all of this with 2 built servers on 1 Redis. See [development.md](development.md#two-server-processes).

### Scaling to zero

On Cloud Run, the service runs 0 to 4 instances (`min_instances` and `max_instances` in `infra/gcp`). When no requests come in for a while, Cloud Run stops every instance. Rooms, Yjs snapshots, deadlines and interviewer state stay in Redis.

- The first visitor after that waits for a cold start, including the page load, because the same container serves the client. The instance connects to Redis and PostgreSQL, writes its first heartbeat, and takes traffic at the first startup probe that passes. Migrations run as a separate job before each deploy, not at start.
- Server timers run only while an instance serves a request or is starting or stopping. With request-based billing, an instance with no open requests gets no CPU, even before Cloud Run stops it. The deadline scheduler, the idle sweep, heartbeats, the room touch, the interviewer sweep and the metrics sampler wait for the next instance.
- An idle instance's Redis connections can be closed while it has no CPU. When it gets a request again, a command on a closed connection fails within its deadline. The client reconnects as soon as the socket reports the failure.
- About 1 second after the scheduler starts, its polls begin to claim overdue deadlines, up to 20 per poll. Each handler reads the stored room again, so a grace period or hint consent that ended long ago ends then, and a deadline whose room is gone is removed.
- The first idle sweep runs 1 sweep interval (60 seconds) after start. Until then, a room idle for more than 30 minutes can still be joined. A room nobody wrote to or refreshed for its TTL (61 minutes) expires in Redis, and its Yjs snapshot and interviewer state expire with the same TTL.
- Heartbeat keys and interviewer leases of stopped instances expire within 15 seconds.
- Daily quotas are counted per UTC day, so they reset without a timer.
- The status history has no rows for minutes with no instance. Rows older than 7 days are deleted only when an instance saves a sample.

## Data model

| Table | Holds |
|-------|-------|
| `problems` | Title, description, difficulty, category, solution, time limit, source and nullable `roadmap_order` (1-based NeetCode position) |
| `test_cases` | Input and expected output as JSON, and whether the case is visible |
| `boilerplate_templates` | Starter code, method name and parameter names per problem and language |
| `hints` | Ordered hints per problem |
| `invite_codes`, `access_sessions` | Private access invites and their sessions (hashes only) |
| `metrics_snapshots` | One JSON row of metrics per minute for each server instance |

Migrations are plain SQL files in `packages/db/src/migrations`, applied in order.

## Conventions

- Database columns use `snake_case` and application code uses `camelCase`. The mapping is done once, in `packages/db/src/types.ts`.
- Socket event names come from `SocketEvents` in `@codeshare/shared`, never from string literals.
- Handlers send events, services hold logic, and repositories talk to the database.
- Logs are structured JSON with a stable `event` name. Secrets are redacted, and room codes are hashed outside development.
- In production, server logs carry a Cloud Logging `severity` and put the text in `message`. Error and fatal logs that include an `err` also carry `stack_trace` and `serviceContext` (service `codeshare`, version `APP_VERSION`), so Error Reporting groups them.
- The server reads all configuration through `apps/server/src/config.ts` and exits at startup if a value is invalid.

## Limits of the current design

- **One server instance with `STATE_STORE=memory`.** Rooms, Yjs documents and interviewer state are in the process. With `redis`, rooms, documents, deadlines and the interviewer are shared, but release retry timers still run in one process.
- **Cold starts.** On Cloud Run, the service scales to zero when idle. The next visitor waits for an instance to start, and server timers run only while an instance is up. See [Scaling to zero](#scaling-to-zero).
- **A crash pauses its users.** They get their seats back at the first retry after the dead instance's heartbeat key expires, 10 to 18 seconds after the crash. A second tab with the same token gets the same retries, is refused while the first tab is live, and then shows the refusal with a Reload button.
- **A Redis failover that loses recent writes stalls ordering.** The room keeps its `createdAt` but its version goes back. Clients then skip the full state fields they saw at a higher version until new commits pass it, or until they leave and open the room again. Nothing recovers from this automatically.
- **The room bus isn't durable.** An interviewer event sent while no instance watches the room is lost. The next sweep starts a runner, but that event isn't replayed.
- **An outage notice can miss a new interview.** An instance that last read a room without an interview doesn't hear that another instance started one. If Redis fails before its next sweep, up to 5 seconds later, its sockets get no outage notice.
- **No persistence for sessions.** With `memory`, a restart or deploy ends active rooms. Nothing about a finished session is stored.
- **No accounts.** Users are anonymous, and limits are per IP address or per room.
- **Python only**, and each room holds 2 users.
