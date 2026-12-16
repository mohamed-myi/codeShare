## TDD Workflow

This project follows TDD. When implementing features:

1. Write failing tests first.
2. Implement code to make tests pass.
3. Run the full test suite before marking a task complete.
4. Always run Vitest for TypeScript and React or `go test ./...` for Go.

Rebuild shared packages before testing dependents. Run `pnpm verify` and `pnpm test --force` across all workspaces.
