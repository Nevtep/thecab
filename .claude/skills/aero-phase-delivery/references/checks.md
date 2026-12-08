# Checks

Run from `apps/web`. Keep output bounded (log to a file, then filter).

| Check | Command | Pass |
|---|---|---|
| Unit tests | `npm run -s test:unit` | No failures |
| One test file | `node --experimental-test-module-mocks --import tsx --test <file>` | No failures |
| Types | `npx tsc --noEmit` | Clean |
| i18n | `npm run -s i18n:check` | Parity |
| Lint | `npm run -s lint` | No more errors or warnings than the base branch |

- Read `apps/web/AGENTS.md` before writing Next.js code.
- No Playwright, browser E2E or automated a11y tests.
- With the review switch on (`gentle-ai review mode status`), assess each work-unit commit as the global rules describe.
