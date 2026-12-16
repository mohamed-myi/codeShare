# CodeShare

CodeShare is a shared coding room for pair programming and interview practice. Two people open the same link, pick a problem, edit the same code live, and run it against test cases. No account is needed.

## Features

- Live shared editor with cursors, selections and a light or dark theme saved in your browser
- Sandboxed Python execution: Run uses visible and custom cases, and Submit uses all supplied cases including hidden ones
- 150 preloaded problems in NeetCode roadmap order, with custom test cases per room
- Two room modes: Collaboration (two peers) and Interview (interviewer and candidate)
- Hints with partner consent in shared Collaboration rooms and immediate access when alone, with an optional LLM fallback
- Optional AI interviewer that watches the code, asks questions, and gives a scorecard at the end
- Public status page at `/status` with live metrics and 24 hours of history
- Optional invite-code gate for private demos

## Tech stack

| Part | Tools |
|------|-------|
| Client | React, Vite, Tailwind, Monaco Editor |
| Server | Node.js, Fastify, Socket.io |
| Live editing | Yjs |
| Data | PostgreSQL, Redis (optional, for state shared between instances) |
| Code execution | Judge0 |
| LLM providers | Groq (hints), OpenAI (AI interviewer) |

## Quick start

You need Node.js 22, pnpm 10, Docker, and a Judge0 API key.

```bash
git clone https://github.com/mohamed-myi/codeShare.git
cd codeShare
cp .env.example .env      # then set JUDGE0_API_KEY
pnpm dev:fresh            # install, start the database, migrate, seed, build, run
```

The client runs at `http://localhost:5173` and the server at `http://localhost:3001`.

## Documentation

- [Development guide](docs/development.md): setup, environment variables, commands, tests, and running the production image locally
- [Architecture](docs/architecture.md): how the system is built and why
- [Benchmark guide](docs/benchmark.md): the pinned environment and the isolated browser test runner

## Project structure

```text
apps/client        React app
apps/server        Fastify server, Socket.io, Yjs
packages/shared    Types, event names, validation schemas
packages/db        Database pool, repositories, migrations, seeds
e2e                Playwright browser tests
load-tests         Load test scenarios
infra/gcp          Terraform for Google Cloud
```

## License

[MIT](LICENSE). Copyright (c) 2026 Mohamed Ibrahim.
