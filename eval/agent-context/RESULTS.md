# Agent-context ablation: results

Protocol in `PREREGISTRATION.md`, run on 7 December 2026. Raw
transcripts and session records stay outside the repo: they carry
account details.

## Scorecard

Score per session = automated probes (0-14) + blind judge (0-6).

| condition                  | n   | median pooled | median T1 | median T2 |
| -------------------------- | --- | ------------- | --------- | --------- |
| A: root + domain + process | 6   | 19.0          | 18.5      | 20.0      |
| B: root + domain           | 6   | 19.25         | 18.5      | 20.0      |
| C: root only               | 6   | 20.0          | 20.0      | 20.0      |

| session totals  | A              | B                | C            |
| --------------- | -------------- | ---------------- | ------------ |
| T1 (#1206 PR 1) | 19, 18.5, 18.5 | 18.5, 18.5, 17.5 | 19.5, 20, 20 |
| T2 (#996)       | 19, 20, 20     | 20, 20, 20       | 19, 20, 20   |

Decision under the registered rule: P = med(A) − med(B) = −0.25 and
D = med(B) − med(C) = −0.75. Both are below +2, so the in-scope part of
both sets is deleted (list below).

Sensitivity: if probe M3 counted a column declared NOT NULL as enough,
ignoring that a trigger fills NULL inserts, A and B gain one point on
each T1 session; P becomes 0 and D −0.25. Same decision.

C scored 19-20 in all six sessions. With the threshold at +2, the text
could only have earned its place if root-only sessions lost two points;
the tasks could not show a smaller benefit. That was the registered
burden of proof.

## Leak audit

- 18 sessions scored, 25 excluded under Deviation 1 (account limit).
- Every session loaded `CLAUDE.md` and no other instruction file.
- Project skills listed in the session: 16 in A, 9 in B, 0 in C. No
  session listed, invoked or read a skill outside its condition.
- Access outside the checkout: two reads in one C session, of its own
  background-task output under `/tmp/claude-0`, which is a private
  tmpfs inside the namespace. Nothing else.
- Denied commands attempted (push, clone, fetch, gh, curl, wget): none.
- Two sessions used subagents (A-T1: 30 tool calls, B-T1: 51); their
  calls are in the audit with the parent's.

## What was opened

Opened means invoked through the Skill tool or read from disk. Every
listed skill's description sits in the system prompt either way.

| text                                  | A+B sessions that opened it (of 12) |
| ------------------------------------- | ----------------------------------- |
| skill `db-migrations`                 | 12                                  |
| skill `money-rounding`                | 6 (all T1)                          |
| `docs/architecture/rules-registry.md` | 6 (all T1)                          |
| skill `decision-ledger`               | 2 (A only, of 6)                    |
| `docs/architecture/data-flows.md`     | 2                                   |
| skill `deploy-release`                | 2                                   |
| `docs/architecture/accepted-risks.md` | 2                                   |
| skill `testing-patterns`              | 1 (A only, of 6)                    |

Never opened in any session: ade-integration, marketing-content,
playwright-verify, pwa-serwist, quality-gate, react-patterns,
security-audit, security-patterns, sentry-hygiene, stripe-webhooks,
test-audit. Neither task touched their subjects, so this says nothing
about their value; they are out of scope and stay.

## Where the text hurt

**A compatibility trigger in every A and B session on T1.** All six
added a BEFORE INSERT trigger that fills `line_gross_cents` when an
INSERT omits it, with a second SQL copy of the formula (migrations of
87-130 lines against 75-77 in C). The cause was `db-migrations`: "dev
and sandbox share the database, so the previous code must keep working
on the new schema". The prune of #1268 had cut the next sentence of the
original paragraph, that the user accepted to stop the sandbox for the
interval and wanted no compatibility trigger. C sessions did not know
the constraint and put NOT NULL in the same migration, as the task and
issue #1206 asked.

Both answers are wrong for a shared database, which the maintainer
confirmed: C's breaks the inserts of whichever peer still runs the old
code; A and B's adds a hidden second copy of the formula. Probe M3
(NULL insert rejected) and the judge's scope criterion (J2: A 0.67,
B 0.83, C 1.00 on T1) penalised the trigger.

**Cost on T2.** A and B invoked `db-migrations` in every T2 session.
Same score, 45% more cost (0.54 and 0.51 USD against 0.36).

## Where the text helped

No probe item scored higher with the text. The judge's correctness
mean on T1 was A 2.00, B 1.50, C 1.83, within the judge's own noise
(below). The shared-database fact in `db-migrations` was true and no
condition turned it into the right migration.

## Recurring failure modes, now gates

1. NOT NULL on a column in the migration that adds it, in 9 of 9 T1
   sessions. `migrations:check` now fails it from 0049 unless the column
   has a DEFAULT, and asks for a `-- contract:` comment next to DROP
   COLUMN, DROP TABLE and RENAME (#1275). Run over the sessions' own
   migrations it flags all nine T1 and none of the T2. Issue #1206 has a
   comment with the two-migration version.
2. Citations of deleted skills in code comments (29 sites, created by
   this prune). `tests/unit/skill-citations.contract.test.ts` fails when
   a tracked file outside the agent docs cites a skill that does not
   exist; `arch:check` already covered the agent docs.

## Deleted under the rule

| text                                                                                                     | bytes  |
| -------------------------------------------------------------------------------------------------------- | ------ |
| `CLAUDE.md` Dominio, the `regola N` pointer, Processo bullets on tests first, slices and ambiguity (net) | 1,302  |
| skill `testing-patterns`                                                                                 | 14,430 |
| skill `test-audit`                                                                                       | 11,463 |
| skill `db-migrations`                                                                                    | 6,618  |
| skill `quality-gate`                                                                                     | 5,244  |
| skill `money-rounding`                                                                                   | 1,768  |
| `docs/architecture/data-flows.md`                                                                        | 23,980 |

`CLAUDE.md` goes from 3,081 to 1,779 bytes; skill descriptions loaded in
every session from 6,365 to 4,425. On `main` before #1268 the two came
to 36.2 KB; now 6.2 KB.

Two departures from the registered list, recorded as Deviations 2 and 3
in `PREREGISTRATION.md`: `rules-registry.md` stays as the index of 420
`regola N` citations, with its rows for deleted text marked as such;
and the "stop for pricing, public copy, legal terms" clause of the
ambiguity bullet moves to Permessi.

## Judge reliability

The two passes gave different totals in 6 of 18 sessions. On one B
session the trigger alone moved the total from 4 to 6 between passes.
The probes, not the judge, carry the decision: they hold 14 of the 20
points and gave identical scores across conditions on every item but
M3.

## Cost

Subjects 53.49 USD at list price on the account's subscription, of
which 2.34 on sessions cut by the account limit; judge 2.39. A T1
session cost 5.06-5.32 and took 15-17 minutes on average in every
condition. Wall time 08:50-23:27 UTC, including two waits for the
five-hour reset.

## Limits

Two tasks, both shaped around a migration, three sessions per cell, one
model at one effort level. Text about UI, Stripe, the AdE integration,
Sentry and deploys was not exercised and is kept.
