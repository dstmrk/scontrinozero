---
name: decision-ledger
description: Use when handing work back: writing the PR title and body, auditing decisions taken where the spec was silent, filing a finding as a GitHub issue, or reporting the cost of a change. Covers the ledger format and triage, the cost table, the squash-merge text constraints and auto-merge timing.
---

# decision-ledger — consegna le decisioni, non il diff

La review riga-per-riga non regge il ritmo con cui il codice viene prodotto.
"LGTM" diventa la risposta di default e la qualità deriva verso quello che
sopravvive a una scorsa distratta. La contromisura non è leggere di più. È
spostare la review su un altro oggetto, quello dove il giudizio umano decide
davvero qualcosa: le decisioni.

Questa skill descrive l'artefatto che consegni a fine task. È un **audit puro**:
non modifica codice, test o stato del build.

## Cos'è una decisione (e cosa non lo è)

Una decisione è **una scelta che hai fatto dove il prompt, la spec o
`CLAUDE.md` tacevano, e che un umano potrebbe voler ribaltare.**

Sono decisioni, nel nostro dominio:

- una soglia inventata: rate limit, timeout, `getStalePendingThresholdMs`, un
  limite di paginazione;
- quale piano gate-a una feature nuova (`src/lib/plans.ts`) e cosa vede chi non
  l'ha;
- il comportamento scelto in un caso che la regola 19 non copre alla lettera —
  cosa vede l'utente quando il fallback scatta;
- la forma di un dato che diventa contratto: nome ed enum di una colonna, shape
  della risposta di un endpoint, chiave di idempotenza;
- una classificazione Sentry (`warn` vs `error`) su un errore nuovo (regola 20);
- **una cosa che hai deciso di NON fare** — uno scope firewall — quando
  qualcuno potrebbe ragionevolmente aspettarsela in questa PR;
- una divergenza consapevole da una convenzione esistente nel repo.

Non sono decisioni, e sporcano il ledger se le metti: naming di variabili
interne, ordine degli import, formattazione, e **tutto ciò che una regola di
`CLAUDE.md` già impone** (quella non è una scelta, è conformità).

## Formato di una voce

Ogni voce si deve leggere **da sola**, senza il diff e senza la chat. Chi legge
conosce il business, non il codice: i termini di dominio si spiegano.

```markdown
### <La scelta in una riga — la scelta, non il file toccato>

- **Dove:** slice / area toccata
- **Scenario:** cosa succede all'utente finale, in italiano, end-to-end
- **La spec taceva su:** cosa non era specificato
- **Alternativa scartata:** …e perché ha perso
- **Conseguenze:** cosa diventa più difficile o più costoso da cambiare dopo
- **Verdetto:** solida · da rivedere · serve l'utente — confidence alta/media/bassa
```

## Regole dure

- **"Funziona" non è un verdetto sulla solidità.** La domanda è quale garanzia
  regge il comportamento, non se il test è verde.
- **Ordina dalla meno confidente alla più confidente.** L'attenzione di chi
  legge è finita. Va spesa dove sei meno sicuro, non dove sei tranquillo.
- **Una lista vuota su un lavoro sostanzioso è un sintomo**, non un buon segno:
  vuol dire che non hai ripercorso la sessione. Rileggila e ritrova le scelte.
- **L'audit non blocca.** Una voce "serve l'utente" rimasta senza risposta non
  ferma la consegna: adotti la chiamata provvisoria, la dichiari come tale,
  tieni la scelta reversibile e vai avanti.
- **Una voce banca una volta sola.** Quello che è già stato deciso e accettato
  in una PR precedente non si ri-elenca.

## Cosa NON ci va

Risultati dei gate, evidenze dei test, narrazione delle review finding,
changelog delle modifiche. Quelli si riportano altrove: il ledger contiene
**solo decisioni che l'utente ora possiede**.

## Il corpo della PR è un messaggio di commit

Il repo mergia solo in squash: titolo e corpo diventano il commit su `main`,
quello che `git blame` mostrerà. Il titolo lo controlla la CI
(`scripts/check-pr-title.mjs`); il corpo no, quindi:

- GitHub lo rimanda a capo a ~72 colonne e perde l'indentazione delle
  continuazioni: scrivi a ~70, bullet di una riga o paragrafi con un lead-in
  in grassetto, niente entità HTML; le tabelle strette sopravvivono.
- Un tag JSX che sembra sparito rileggendo dall'API c'è ancora in git
  (`git log -1 --format=%B`): verifica lì prima di riscrivere.
- Si scrive prima del merge: dopo è storia immutabile.

**Auto-merge.** Il tool rifiuta una PR già `clean` e il merge diretto è
bloccato dall'hook, quindi si abilita subito dopo la creazione, con il corpo
già completo, mentre la CI gira. Su una PR di sola doc il verde arriva in
~15 s: un cambio di decisione o di costo va nel corpo prima del push che lo
porta. Nello stesso turno incolli in chat ledger e costo. Se la PR è già
`clean`, lo dici e il merge è dell'utente; fa eccezione una PR di Dependabot,
che mergi in squash con `expectedHeadSha`. Un branch `behind` lo riallinei tu
con un merge di `main`.

Lo squash crea un commit nuovo: il branch mergiato non è antenato di `main`,
e un follow-up riparte da `origin/main` anche tenendo lo stesso nome.

## Dove finisce ogni voce

Il commit risponde a "perché è così". Non risponde a "cosa devo fare la
prossima volta" né a "cosa è rimasto aperto": per quelle due domande nessuno va
a scavare nella storia. Quindi ogni voce ha anche una destinazione fuori dalla
PR:

| Verdetto                              | Destinazione                                                                 |
| ------------------------------------- | ---------------------------------------------------------------------------- |
| solida + diventa invariante           | promossa nella skill che possiede il dominio (regola 7)                      |
| solida + resta un dettaglio           | resta nella PR, nient'altro da fare                                          |
| da rivedere, non risolta in questa PR | issue GitHub nuova, linkata dalla PR (sezione sotto)                         |
| serve l'utente                        | resta nella PR con la chiamata provvisoria dichiarata, in attesa di risposta |

I messaggi dei commit intermedi, invece, non sopravvivono allo squash: sono
appunti di lavoro. Non metterci niente che non sia anche nel corpo della PR.

## Un finding diventa un'issue

Una voce "da rivedere" che resta aperta, o un difetto trovato strada facendo
fuori dallo scope della PR, diventa un'issue GitHub prima di chiudere il task
(regola 33), e la PR la linka. Prima di aprirla cerca fra le issue aperte e in
`docs/architecture/accepted-risks.md`: un finding già registrato, o una scelta
già accettata, non si riapre come voce nuova.

**Il corpo si legge da solo.** Chi lo implementerà, quasi sempre un agente,
parte da lì e da nient'altro: deve poter chiudere l'issue senza la
conversazione che l'ha generata e nel rispetto delle regole sempre-attive.
Struttura:

- `**Categoria:** … · **Severità:** …` e `**File:**` con i path coinvolti;
- **Problema**: lo scenario concreto, con i numeri misurati e la data;
- **Fix**: la soluzione decisa, oppure le opzioni con la raccomandata;
- **Test**: gli edge case che il fix deve coprire (regola 4);
- **Trigger**: per un finding rimandato, cosa lo rende urgente.

**Label.** Una di priorità (`P1` alta, `P2` media, `P3` bassa) e una di
categoria, fra quelle elencate nella regola 33. Un'idea di prodotto senza
domanda documentata prende `nice-to-have` al posto della priorità. **Mai
`ready`**: dire che cosa un agente può prendere da solo è una decisione
dell'utente.

**Chiusura.** Un fix completo porta `Closes #N` nel corpo della PR, e l'issue
si chiude al merge su `main`. Un fix parziale non usa `Closes`: la PR cita
l'issue, e **dopo** il merge il corpo dell'issue si aggiorna con quello che
resta, così torna a leggersi da solo.

La parola chiave resta **in inglese** anche in un corpo scritto in italiano:
GitHub riconosce solo `Closes`, `Fixes`, `Resolves` (e le loro coniugazioni)
seguiti da `#N`. "Chiude #1106" nella PR #1118 non ha chiuso nulla: l'issue è
rimasta aperta dopo il merge ed è stata chiusa a mano. Per una PR che è solo
una parte del lavoro si scrive `Parte di #N`, che di proposito non chiude.

## La tabella del costo (sempre per ultima, dopo il ledger)

Il ledger dice **cosa** è stato deciso; questa dice **quanto è costato**.

```bash
git diff --stat main...HEAD
```

|                                    | aggiunte | tolte | netto |
| ---------------------------------- | -------- | ----- | ----- |
| Codice di produzione (no commenti) |          |       |       |
| Commenti                           |          |       |       |
| Test e fixture                     |          |       |       |
| Doc e skill                        |          |       |       |

Poi **un paragrafo** che nomina le **superfici strutturali** nuove — quelle che
l'utente adesso mantiene e che un conteggio di righe nasconde: una colonna, un
indice, un endpoint, una env var, un hook, una dipendenza, un file di config.
Su un hobby project a costi fissi ~€0 e "un solo container" (Principi guida),
questa riga conta più del totale.

Escludi il churn del formatter su file che il lavoro non ha toccato per altri
motivi — e **dichiara** di averlo escluso.

**Il numero si dichiara sempre, qualunque sia.** Una grossa aggiunta netta per
un cambio di comportamento piccolo è un finding da riportare, non un numero da
seppellire: se te ne accorgi qui e non nel momento in cui è successo, dì anche
in quale passaggio è successo.

## Template pronto per la PR

```markdown
## Decisioni prese dove la spec taceva

> Audit puro: nessuna modifica al codice. Ordinate dalla meno confidente.

### 1. <titolo> — _da rivedere, confidence bassa_

…

### 2. <titolo> — _solida, confidence alta_

…

## Costo

| …   | aggiunte | tolte | netto |
| --- | -------- | ----- | ----- |

**Superfici strutturali nuove:** …
```
