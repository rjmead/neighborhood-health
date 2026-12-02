# Neighborhood Health Snapshot

Enter a US ZIP code and get a one-page health profile of the area: key CDC PLACES health
measures compared with the state and the nation, nearby healthcare providers (NPI Registry),
and current state flu activity (Delphi FluView), with a plain-language AI summary.

Local-only side project. Status: **Phase 0** (scaffold + captured fixtures).
Planning docs: [`.claude/01-scope-overview.md`](.claude/01-scope-overview.md) and
[`.claude/02-implementation-plan.md`](.claude/02-implementation-plan.md).

## Layout

- `server/` Node + TypeScript (Fastify, better-sqlite3, Vitest). API on port **5401**.
- `web/` Vite + React + TypeScript. Dev server on port **5400**, proxies `/api` to the server.
- `config/` measure list and data-source settings.
- `scripts/` one-off tools (fixture capture).
- `data/` local SQLite DB and raw downloads (gitignored).

## Commands

```sh
npm install                # install all workspaces
npm run dev                # server (5401) + web (5400) together; open http://localhost:5400
npm test                   # server tests (Vitest), offline
npm run typecheck          # tsc for server, web and scripts
npm run build              # build server (dist/) and web (web/dist/)
npm run capture-fixtures   # re-capture real API responses into server/test/fixtures/
```

Copy `.env.example` to `.env` if you need to change settings. LLM mode is `fake` by default;
live model calls are never enabled without an explicit decision.
