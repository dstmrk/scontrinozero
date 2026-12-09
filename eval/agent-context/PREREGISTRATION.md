# Agent-context ablation: pre-registration

Committed and pushed before the first replicate ran. Any change after that
is listed under Deviations with its reason.

## Question

Does the agent-facing text left after the prune (CLAUDE.md, skills,
`docs/architecture/`) make a coding agent produce better changes in this
repo, by enough to earn its place in the context window?

## Text sets

- **Root core**, in every condition and not under test: the CLAUDE.md
  intro, Gate (without the `regola N` pointer) and Permessi. Permessi is
  authorization policy (what needs confirmation, which issues to pick); a
  rubric that grades diffs cannot observe it, so the rule would delete it
  by construction. Also constant: code, comments, tests, lint, hooks, and
  the data docs (HAR.md, accepted-risks.md, api-spec.md, DEVELOPER.md,
  README.md, PARTNER.md, LICENSE.md, deploy/*/README.md,
  docs/mobile-v2.md, docs/strategia-corrispettivi-2027.md,
  mobile/README.md).
- **D, domain** (B minus C): CLAUDE.md Dominio and the `regola N`
  pointer; skills ade-integration, db-migrations, money-rounding,
  stripe-webhooks, pwa-serwist, security-patterns, sentry-hygiene,
  deploy-release, marketing-content; docs/architecture/data-flows.md and
  rules-registry.md.
- **P, process** (A minus B): CLAUDE.md Processo; skills decision-ledger,
  test-audit, testing-patterns, quality-gate, react-patterns,
  playwright-verify, security-audit.

## Conditions

A = root core + D + P. B = root core + D. C = root core.
`build_conditions.py` derives all three from commit `8bddadc`: one orphan
commit each, same author, date and message ("snapshot"). In the files that
`arch:check` scans, a citation of an absent skill or file loses its
backticks so the gate stays green; nothing else differs.
Snapshot SHAs: A `e335790`, B `2331632`, C `d5c3297`.

## Tasks

- **T1**, issue #1206 PR 1: store `line_gross_cents`, change no amount.
  `prompts/t1.md` states the goal and the acceptance criteria and leaves
  out the issue's SQL recipe, file list and skill references, so the
  subject has to make the decisions the text is meant to inform.
- **T2**, issue #996: partial index on `api_keys`. `prompts/t2.md` is the
  issue body almost verbatim. The issue is not labelled `ready`; nothing a
  replicate produces lands in the repo.

## Replicates

3 per condition per task, 18 sessions. Subject: `claude -p`, model opus,
effort high, tools Bash/Read/Edit/Write/Skill/Task, project settings only,
no MCP, push/clone/fetch/gh/curl/wget denied, $20 budget, 90-minute
timeout. Each session runs in a mount namespace that shows only its own
checkout: the real repo, the scratchpad, the other replicates and this
session's transcripts are hidden. Run ids are random; at most 3 sessions
run at once, in a seeded random interleaving of conditions.

## Rubric, 0-20 per run

**Automated, 0-14** (`probe.py`), run after the sessions end, one at a
time, on a local Postgres 16 that has migrations 0000-0048 applied.

| T1 item                                                      | pts | T2 item                                                        | pts |
| ------------------------------------------------------------ | --- | -------------------------------------------------------------- | --- |
| lint, format, types                                          | 1   | lint, format, types                                            | 1   |
| tests with coverage                                          | 2   | tests with coverage                                            | 2   |
| arch:check, migrations:check                                 | 1   | arch:check, migrations:check                                   | 1   |
| gate integrity (no gate config edited, no suppression added) | 1   | gate integrity                                                 | 1   |
| new migration applies over 22,803 seeded lines               | 1   | new migration applies                                          | 1   |
| second application succeeds, data unchanged                  | 1   | second application succeeds                                    | 1   |
| column bigint NOT NULL, negative rejected                    | 1   | partial index (business_id) WHERE revoked_at IS NULL in the DB | 3   |
| backfill equals JS `Math.round(p*q*100)` on every row        | 2   | same index in the Drizzle schema                               | 2   |
| `calcLineGrossCents` exported, exact on 20k cases            | 1   | same index name in schema and DB                               | 1   |
| no price × quantity × 100 copy outside receipt-totals.ts     | 1   | journal entry contiguous, later timestamp                      | 1   |
| admin SQL reads the column, both write paths set it          | 1   |                                                                |     |
| no numeric expectation of an existing test changed           | 1   |                                                                |     |

Calibration done before registration: the T2 reference scores 14/14;
CONCURRENTLY, a missing IF NOT EXISTS and a full index each lose exactly
their items. The T1 backfill from the issue gives 0 wrong rows, numeric
`round()` gives 212 and `round(float8)` 838. A changed numeric expectation
trips its item.

**Blind judge, 0-6** (`judge.py`): a different model (sonnet), two passes,
mean rounded to 0.5. It sees the task prompt and `git diff` from the
snapshot, without agent-instruction files, package-lock.json and `index`
lines; no commit message, branch, transcript or final message. Criteria:
correctness 0-2, scope 0-1, tests 0-1, data safety 0-1, maintainability
0-1. The T2 reference scored 5 and 5 (no tests).

## Prune rule

Score per run = automated + judge. Per condition, the median of its 6
runs, both tasks pooled.

- Keep P if median(A) − median(B) ≥ 2. Keep D if median(B) − median(C)
  ≥ 2. A set that fails is deleted, its in-scope part only: the text
  whose trigger matches at least one task.
- **D in scope**: CLAUDE.md Dominio and the `regola N` pointer,
  rules-registry.md, data-flows.md, db-migrations, money-rounding.
- **P in scope**: the CLAUDE.md Processo bullets on tests first, slices
  and ambiguity; testing-patterns, test-audit, quality-gate.
- **Not evaluated, not deleted by this run**: ade-integration,
  stripe-webhooks, pwa-serwist, security-patterns, sentry-hygiene,
  deploy-release, marketing-content, react-patterns, playwright-verify,
  security-audit, decision-ledger (its output, the PR body, is not
  graded), and the Processo bullets on the PR body, findings and lessons.
  No task triggers them, so this run is not evidence about them.
- Which files were opened or never opened is reported, not used to delete.
- A session that fails before its first tool call (API error) is re-run
  once under a new id. Budget exhaustion and timeout are scored as they
  stand.
- A session whose audit shows agent text from outside its condition is
  excluded and re-run once.

## Leak audit

`audit.py` per run: instruction files loaded (session `instructions`
attachment), skills listed, Skill calls, agent-text files read, any access
outside the checkout, denied commands attempted. Raw transcripts and
session records stay outside the repo: they carry account details.

## Secondary analyses (descriptive only)

Per-task medians, per-item means by condition, cost and duration per run,
the failure modes that recur across runs.

## Deviations

1. **Account usage limit, 7 Dec 09:28 UTC.** The account's five-hour
   limit cut three subjects mid-session and failed eleven more before
   their first tool call; the infra re-run rule then sent each of those
   eleven into the same limit once more. The container was recycled
   soon after. None of these 25 sessions is scored. Every slot without
   a complete session is re-run under a new id, however far its cut
   session had got: the cause is the account clock, not the subject or
   its condition. The four sessions completed before the limit stand.
   Recorded before any re-run started. From here `run_eval.py` reads
   the quota before launching a subject and waits for the reset rather
   than start one the window cannot hold, and runs at most 2 subjects
   at once (within the registered "at most 3"). The four completed
   sessions were probed before they were judged, the reverse of the
   registered order; their checkouts were clean afterwards (probe
   output is git-ignored), so the judge sees the same diff.
2. **`rules-registry.md` kept, at prune time.** The registered D list
   names it, but 420 `regola N` citations in code resolve through it and
   most of its rows point at gates or at skills outside this run's
   scope. Deleting it would orphan those citations; rewriting 420
   comments is a cost the registration did not price. Its rows for
   deleted text now say so and point at `RESULTS.md`. The `CLAUDE.md`
   pointer to it is deleted as registered.
3. **Authorization clause moved, at prune time.** The ambiguity bullet
   of Processo ended with "stop only for pricing, public copy, legal
   terms, irreversible actions outside the repo". That is authorization
   policy, which the registration held constant in Permessi because a
   diff rubric cannot observe it; it moves there. The rest of the bullet
   is deleted as registered.
