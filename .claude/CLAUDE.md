# Neighborhood Health Snapshot: working rules

Planning docs live in this folder: `01-scope-overview.md`, `02-implementation-plan.md`,
`03-respiratory-data-decision.md`.

## Implementing phases

- **Every phase in `02-implementation-plan.md` is implemented by a new agent** (a fresh
  subagent), never inline in the main conversation. The main conversation writes the brief,
  launches the agent, then checks its report: re-run the tests, typecheck and build, and
  spot-check the key claims before telling the user the phase is done.
- The brief must point the agent at the planning docs and the phase's section, list the
  decisions and quirks from earlier phases' notes that matter, and restate the constraints below.
- Agents do **not commit**. The user decides when to commit each phase.
- An agent ticks its phase in the plan's Progress list only if every exit criterion passes,
  and adds a short "Phase N notes" block for anything that deviates or matters later.

## Constraints for every phase

- No live LLM calls and no API keys: `LLM_MODE=fake` unless the user explicitly says otherwise.
  `.env` holds a fake placeholder key; never print or commit it.
- Only public, no-auth APIs; be polite (sequential or small concurrency, the configured
  User-Agent, no personal info in requests).
- `data/` (SQLite DB and raw downloads) is gitignored and rebuildable with `npm run ingest`.
- `npm test`, `npm run typecheck` and `npm run build` must pass at the end of a phase.
