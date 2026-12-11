# Development guide

## Requirements

- Node.js 22 (`.nvmrc` pins the exact version)
- pnpm 10 (`corepack enable pnpm`)
- Docker, for PostgreSQL and Redis
- A Judge0 API key from [RapidAPI Judge0 CE](https://rapidapi.com/judge0-official/api/judge0-ce)

## First run

```bash
cp .env.example .env      # then set JUDGE0_API_KEY
pnpm dev:fresh
```

`pnpm dev:fresh` installs dependencies, starts PostgreSQL and Redis in Docker, runs the migrations, seeds the problems, builds every workspace, and starts the dev servers. The client is at `http://localhost:5173` and the server at `http://localhost:3001`. To test a room alone, open the room link in a second private window.

After the first run, `pnpm db:up` and `pnpm dev` are enough.

## Environment variables

`.env.example` lists every variable with its default. The server validates all of them at startup (`apps/server/src/config.ts`) and exits with the names of the invalid fields. The ones you are most likely to set:

| Variable | Needed | Purpose |
|----------|--------|---------|
| `DATABASE_URL` | Yes | PostgreSQL connection string |
| `JUDGE0_API_KEY` | Yes | Code execution |
| `OPENAI_API_KEY` | No | Turns on the AI interviewer |
| `GROQ_API_KEY` | No | LLM hint fallback, with `ENABLE_LLM_HINT_FALLBACK=true` |
| `STATE_STORE` | No | `memory` (default) or `redis` for state shared between instances |
| `REDIS_URL` | With `redis` | Redis connection string |
| `REDIS_KEY_PREFIX` | No | Prefix for every Redis key and channel (default `codeshare:`) |
| `TRUSTED_PROXY_HOPS` | Behind a proxy | Number of proxies that append to `X-Forwarded-For`. See [Client IPs behind a proxy](#client-ips-behind-a-proxy). `0` (default) uses `TRUSTED_PROXY_IPS` |
| `ENABLE_PRIVATE_ACCESS` | No | Puts the app behind invite codes |
| `ACCESS_SESSION_SECRET` | With private access | Signs invite sessions |
| `ENABLE_PROBLEM_IMPORT` | No | Turns on LeetCode import |
| `METRICS_AUTH_TOKEN` | No | Bearer token for `GET /metrics`, at least 32 characters. Without it, `/metrics` answers 404 |

Never commit `.env`. Keys must not appear in code or logs.

### Client IPs behind a proxy

With `TRUSTED_PROXY_HOPS=N`, the server uses the Nth `X-Forwarded-For` entry from the right as the client IP. Set N to the number of proxies that append an entry:

- Use `1` for direct `run.app` traffic. Google's front end appends the client IP as the last entry.
- Behind an external Application Load Balancer, use `2`. In the same change, set the Cloud Run ingress to internal and load balancer (`INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER`). If you don't, a caller can reach `run.app` directly and choose its own IP.

After the first deploy, log the raw header once to confirm its format.

## Commands

```bash
pnpm dev            # client and server with hot reload
pnpm build          # build every workspace
pnpm verify         # lint, type-check and unit tests
pnpm lint:fix       # apply Biome fixes

pnpm db:up          # start PostgreSQL and Redis
pnpm db:down        # stop them
pnpm db:migrate     # apply SQL migrations
pnpm db:seed        # load the problem set
pnpm db:reset       # recreate the database, then migrate and seed
```

Run one workspace with a filter, for example `pnpm --filter @codeshare/server test`.

The server and the client import `@codeshare/shared` and `@codeshare/db` from their `dist` folders. After a change in `packages/shared/src` or `packages/db/src`, rebuild that package before you test a workspace that uses it.

## Tests

| Kind | Command | Notes |
|------|---------|-------|
| Unit and integration | `pnpm test` | Vitest. Tests are in `__tests__` folders next to the source. |
| Browser | `pnpm e2e` | Playwright. Starts its own disposable PostgreSQL container and stub providers, so it needs Docker but no `.env`. |
| Script tests | `pnpm test:harness` | Tests for the runner scripts in `scripts/`. |
| 2 processes | `pnpm test:multi-instance` | 2 server processes on 1 Redis act as 1 service. See [Two server processes](#two-server-processes). |
| Load | `pnpm load-test:auto` | Starts the server and a Judge0 stub, then runs the scenarios in `load-tests/src/scenarios`. `pnpm load-test:smoke` runs a fast subset. |

`pnpm verify:benchmark` runs everything in the pinned environment. See [benchmark.md](benchmark.md).

Tests that need a real Redis use `describeWithRedis` from `apps/server/src/__tests__/helpers/redisTestHelper.ts`. They skip when `TEST_REDIS_URL` is unset. With `REQUIRE_REDIS_TESTS=1`, as in CI, they fail if Redis is missing or unreachable. To run them locally:

```bash
pnpm db:up
TEST_REDIS_URL=redis://127.0.0.1:6379 pnpm test --force
```

Each suite uses its own key prefix, so suites can share one Redis.

## Two server processes

`pnpm test:multi-instance` builds the server and starts PostgreSQL and Redis in Docker, the provider stubs, and 2 server processes. All processes in a run share `STATE_STORE=redis` and 1 key prefix for that run. Real Socket.io and Yjs clients then check, in order:

1. Users on different processes join 1 room, edit, run code, and ask for hints. An unanswered hint request times out once.
2. After a SIGKILL of 1 process, a new process starts at once. The killed process's user takes the same seat on the other process with the same editor content, but not before the killed process's heartbeat key expires. The other user stays connected.
3. After a SIGTERM of the other process, its users move to the new process at once, with no refusal, the same identity and the same editor content. The room stays in Redis.
4. A user who doesn't come back is removed once, no sooner than the grace period after it left. In step 2, both live processes race to do this.
5. No process logs an error, a warning for a failed step, or a rejected payload.

A run takes about 1 minute and stops at the first failed step. With `TEST_REDIS_URL` set, it uses that Redis and starts none, as in CI. Server logs are in `test-results/codeshare-multi-*/`. It removes its containers, processes and Redis keys after success, failure, Ctrl-C or SIGTERM.

To start 2 processes yourself after `pnpm db:up` and `pnpm build`, run each of these in its own terminal:

```bash
bash scripts/run-with-env.sh env STATE_STORE=redis REDIS_URL=redis://127.0.0.1:6379 PORT=3001 node apps/server/dist/index.js
bash scripts/run-with-env.sh env STATE_STORE=redis REDIS_URL=redis://127.0.0.1:6379 PORT=3002 node apps/server/dist/index.js
```

The load tests LT-1, LT-6 and LT-9 can run on 2 processes too. Clients are spread over both:

```bash
pnpm load-test --auto-start --instances 2 --redis-url redis://127.0.0.1:6379 --scenarios LT-1,LT-6,LT-9
```

With 2 processes, LT-1 samples the heap of the first one only. After the run, the runner waits for both processes to exit and deletes the run's Redis keys.

## Private access

With `ENABLE_PRIVATE_ACCESS=true` and an `ACCESS_SESSION_SECRET`, the app asks for an invite code. Manage codes from the command line:

```bash
pnpm invite create --label "Demo"
pnpm invite list
pnpm invite revoke --id <invite-id>
```

The plain code is printed once. Only hashes are stored. Create invites with the same secret the server uses.

## Run the production image locally

The Dockerfile builds one image that serves the API, the WebSockets and the built client on port 8080.

```bash
pnpm db:up
pnpm db:migrate && pnpm db:seed    # first time only
pnpm app:up                        # build the image and start it
```

Open `http://localhost:8080`. `pnpm app:down` stops everything. The container reads secrets from `.env`, and `docker-compose.yml` overrides the port, database host and origins.

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| Server exits with `bootstrap_validation_failed` | Fix the variables named in `invalid_fields` in `.env` |
| The problem list is empty | Run `pnpm db:migrate` and `pnpm db:seed` |
| `role "codeshare" does not exist` | Another PostgreSQL owns port 5432. Stop it, or map a different host port in a local `docker-compose.override.yml` and update `DATABASE_URL` |
| Type errors about `@codeshare/shared` after a pull | Run `pnpm build` |
| The interviewer tab does nothing | Set `OPENAI_API_KEY` and restart the server |
