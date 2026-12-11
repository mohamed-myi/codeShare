# codeShare

Shared coding rooms: live editing, sandboxed Python execution, hints, and an AI interviewer.

Read these before you work in an area:

- [docs/architecture.md](docs/architecture.md): system design, conventions, and current limits
- [docs/development.md](docs/development.md): setup, commands, and tests
- [docs/benchmark.md](docs/benchmark.md): required when preparing a benchmark task, changing test infrastructure, or validating the baseline

## Workflow

This project follows TDD:

1. Write failing tests first.
2. Implement code to make the tests pass.
3. Run `pnpm verify` (lint, type-check, tests) before marking a task complete.

Use the workspace Vitest scripts through `pnpm test --force`. Rebuild shared packages before testing dependents. Test behavior at public boundaries, including invalid input and concurrency when applicable. Investigate failures at their source and preserve existing assertions.

Stage or commit only when the user explicitly requests it.

## Rules

- TypeScript strict mode. No `any` without a comment that justifies it.
- Validate at boundaries with Zod: socket payloads, HTTP bodies, environment variables, provider responses.
- Use `SocketEvents` constants from `@codeshare/shared` for event names.
- Handlers send events, services hold logic, repositories talk to the database. Map `snake_case` rows to `camelCase` only in `packages/db/src/types.ts`.
- Use the logging utilities with a stable `event` name. No ad hoc `console.*` in runtime code, and no secrets in logs.
- The server must send a result or an error event for every request, so the client is never left locked.

## Gotchas

- **Shared packages resolve from `dist`.** After a change in `packages/shared/src` or `packages/db/src`, rebuild the package before running server or client tests.
- **Do not exclude tests in `apps/client/tsconfig.app.json`.** Vitest reads it to resolve JSX for test files.
- **Client test settings belong in `apps/client/vitest.config.ts`**, not in `vite.config.ts`.
- **Room-limit rejections come from the auth middleware.** It emits `EVENT_REJECTED` before the handler runs, so tests for those limits listen for that event.
- **Use `nullish()` for harness and Judge0 output.** Python prints `null` for absent fields.
- **Mocks:** use `vi.hoisted()` for variables used inside `vi.mock()` factories, and register `waitForEvent` listeners before emitting.
