# Registro regole — `regola N` → dove vive

Il codice cita `regola N` in centinaia di punti; questa è la rubrica per
risolvere la citazione. La numerazione è stabile e non si ricicla. Dove una
regola è diventata un gate, il gate è la fonte e il suo messaggio d'errore la
spiega.

- **1** Branch, PR, merge squash, cosa chiede conferma → hook
  `.claude/hooks/block-push-to-main.sh`, `.claude/hooks/block-commit-on-main.sh`,
  `.claude/hooks/block-direct-merge.sh`; `CLAUDE.md` (Permessi).
- **2** Test prima dell'implementazione, un test file per ogni file con
  logica → coverage per file in `vitest.config.ts`; `CLAUDE.md` (Processo).
- **3** Ambiguità: proponi, non chiedere a vuoto → `CLAUDE.md` (Processo).
- **4** Edge case coperti da test → `CLAUDE.md` (Processo).
- **5** Una slice = un contratto verificabile da solo → `CLAUDE.md` (Processo).
- **6** Assorbita nella 7.
- **7** Una lezione diventa un gate → `CLAUDE.md` (Processo).
- **8** Marketing: mai promettere feature non live → skill `marketing-content`;
  prezzi e durata della prova → `src/lib/plan-copy.contract.test.ts`.
- **9** Boundary delle API → lint (`readJsonWithLimit` nei route handler) in
  `eslint.config.mjs`, `src/app/api/route-uuid-params.contract.test.ts`.
- **10** SDK esterni in try-catch → 503 → skill `security-patterns`.
- **11** Migrazioni handwritten → `.claude/hooks/block-drizzle-generate.sh`,
  `scripts/check-migrations.mjs`, skill `db-migrations`.
- **12** CI failure opaco: chiedi file e riga → skill `quality-gate`.
- **13** Debug HTTP in produzione: diagnostic logging prima del fix → skill
  `ade-integration`.
- **14** HAR: cross-reference di ogni request → skill `ade-integration`.
- **15** Link marketing→app: `appHref()` dal Server Component, plain `<a>` →
  `src/lib/signup-source.contract.test.ts`,
  `src/lib/client-boundary.contract.test.ts`.
- **16** Mock tipati senza spread in `vi.fn()` a zero argomenti → `npm run type-check`.
- **17** Importi per riga in centesimi → `src/lib/receipts/receipt-totals.ts`,
  `src/lib/receipts/line-gross-formula.contract.test.ts`, skill
  `money-rounding`.
- **18** Env d'identità baked al build; `??` non scatta su `""` → skill
  `deploy-release`.
- **19** Server action di lettura: degradare a `{ error }` → `CLAUDE.md` (Dominio).
- **20** Errori d'input utente: `warn`, non `error` → `CLAUDE.md` (Dominio),
  skill `sentry-hygiene`.
- **21** Telemetria rilasciata solo quando la sentinella appare in Sentry →
  skill `deploy-release`.
- **22** `Sentry.setUser({ id })` dentro `getAuthenticatedUser` →
  `src/lib/server-auth.ts` e i suoi test.
- **23** Fingerprint stabile per i flow AdE multi-step → `src/lib/logger.ts`
  (`sentryFingerprint`) e `src/lib/logger.test.ts`.
- **24** `assertIdentityEnv()` prima istruzione di `registerNode()` →
  `src/lib/identity-env.ts` e i suoi test.
- **25** Deploy concluso solo con le probe live + env + drain → skill
  `deploy-release`.
- **26** Doc che citano path e skill vivi → `npm run arch:check`
  (`scripts/check-architecture-docs.mjs`).
- **27** Date derivate e grandezze possedute da Stripe → skill `stripe-webhooks`.
- **28** Niente compatibilità interna → `CLAUDE.md` (Dominio).
- **29** Prima le dipendenze già installate → `CLAUDE.md` (Dominio).
- **30** Sotto Turbopack un plugin webpack-only non gira senza errore →
  `scripts/check-service-worker.mjs`, skill `pwa-serwist`.
- **31** Niente `route.ts`/`page.tsx` sotto una cartella `_nome` →
  `src/app/routable-segments.test.ts`.
- **32** Ledger delle decisioni e costo nel corpo della PR → `CLAUDE.md`
  (Processo), skill `decision-ledger`; titolo → `scripts/check-pr-title.mjs`.
- **33** Backlog nelle issue, label `ready` → `CLAUDE.md` (Permessi).
