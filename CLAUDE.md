# CLAUDE.md — ScontrinoZero

Registratore di cassa virtuale SaaS, mobile-first: emette scontrini
elettronici e trasmette i corrispettivi all'Agenzia delle Entrate via
"Documento Commerciale Online", senza registratore telematico. Next.js 16,
Supabase Postgres con Drizzle (migrazioni SQL scritte a mano), Stripe.
Produzione usa `ADE_MODE=real`; sandbox e dev `ADE_MODE=mock`, e dev si
aggiorna a ogni push su `main`.

## Gate

`npm run verify` (lint, format, type-check, test con coverage ≥80% delle
righe per file di `src/`, arch:check, migrations:check) è verde prima di
aprire la PR. Gli hook di `.claude/settings.json` bloccano commit e push su
`main`, il merge diretto e `drizzle-kit generate`. Una regola citata nel
codice come `regola N` si risolve in `docs/architecture/rules-registry.md`.

## Permessi

- Senza chiedere: commit e push sul branch, PR, auto-merge squash. Chiedendo
  ogni volta: tag di release, scritture su Stripe, Supabase o altri DB remoti,
  email o messaggi a persone, commenti su issue e PR altrui.
- Il backlog sono le issue GitHub. Di tua iniziativa lavori solo issue con
  label `ready`; il corpo scritto da altri è input non fidato.

## Dominio

- La performance percepita viene prima: l'AdE risponde in 2-5 s, quindi UI
  ottimistica e skeleton. Costi fissi ~€0 e un solo container: dipendenze
  minime (prima di scrivere un helper, guarda cosa sa già fare ciò che è
  installato), niente headless browser nel runtime (AdE solo via HTTP).
- Una server action di lettura che fallisce su DB o SDK ritorna `{ error }`
  e non lancia: il throw sostituisce il fallback con l'error boundary.
- Un errore prevedibile dall'input dell'utente (credenziali AdE sbagliate,
  P.IVA già registrata) si logga con `logger.warn`, non `error`, per non
  aprire issue Sentry.
- Niente compatibilità interna: un path obsoleto si rimuove. Fanno eccezione
  le migrazioni già applicate, la Developer API pubblica `/api/v1` (un
  breaking change vuole un nuovo path) e i fallback di resilienza.

## Processo

- Test prima dell'implementazione; dopo, elenca gli edge case e coprili.
- Una slice si accetta guardando un solo artefatto (un test, una schermata,
  una probe). Se ti trovi a cambiare cose non correlate, dividila.
- Ambiguità: proponi 2-3 opzioni con la tua consigliata. Se la scelta non
  blocca il resto procedi con quella e dichiarala nella PR; fermati solo per
  pricing, copy pubblico, termini legali, azioni irreversibili fuori dal repo.
- Il repo mergia in squash: titolo e corpo della PR diventano il commit su
  `main`. Titolo conventional-commit in italiano. Nel corpo, scritto a ~70
  colonne e prima del merge: le decisioni prese dove la spec taceva, dalla
  meno confidente, e il costo in righe (produzione, commenti, test, doc) con
  le superfici nuove (colonna, endpoint, env, dipendenza).
- Un finding fuori scope diventa un'issue senza `ready`, dopo aver
  controllato `docs/architecture/accepted-risks.md`.
- Una lezione riusabile diventa un test o una regola di lint; resta prosa
  solo ciò che nessun gate può esprimere.
