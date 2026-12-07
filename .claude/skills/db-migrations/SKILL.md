---
name: db-migrations
description: Use when writing a SQL migration under supabase/migrations/, changing src/db/schema/, backfilling a column, binding Date values in raw sql`` templates, or relying on a DB constraint or transaction for correctness. Covers backfill in a guarded DO block, NOT NULL in two steps, dev and sandbox sharing one DB, and validating SQL without a live Postgres.
---

# db-migrations — Migrazioni handwritten, transazioni, gotchas Drizzle

## Migrazioni handwritten

Dopo `0000_initial.sql` ogni migrazione è scritta a mano: file
`NNNN_descrizione.sql` con un header che dice il perché, voce in
`supabase/migrations/meta/_journal.json`, schema Drizzle aggiornato in
`src/db/schema/`. `npm run migrations:check` verifica journal, SQL
rieseguibile e assenza di `CONCURRENTLY`; il suo messaggio d'errore dice come
correggere.

**Backfill: legalo alla creazione della colonna.** Una colonna nuova con dati
per le righe esistenti va in un solo `DO` block guardato su
`information_schema.columns`:

```sql
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = '<tab>' AND column_name = '<col>'
  ) THEN
    ALTER TABLE <tab> ADD COLUMN <col> <tipo>;
    UPDATE <tab> SET <col> = <valore>;
  END IF;
END $$;
```

`ADD COLUMN IF NOT EXISTS` seguito da `UPDATE … WHERE <col> IS NULL` sembra
idempotente e non lo è: al secondo giro il `WHERE` seleziona le righe nuove,
dove `NULL` ha già un significato suo. Se dopo la migrazione `NULL` deve
voler dire qualcosa, le righe storiche prendono un valore esplicito
(`'unknown_pre_tracking'`, vedi `0038_ade_credentials_verify_outcome.sql`).
`NOT NULL` su una tabella popolata: nello stesso `DO` block dopo il backfill,
oppure nullable ora e `SET NOT NULL` in una migrazione successiva.

**Dev e sandbox condividono il DB Supabase.** Il primo che si aggiorna
applica la migrazione anche per l'altro, che gira ancora col codice vecchio:
il codice precedente deve funzionare sullo schema nuovo (colonne nullable o
con default, niente rename né drop nella stessa release).

**Validare senza un Postgres.** In una sessione cloud si usa PGlite
installato nella scratchpad, mai nel `package.json`: applica i `.sql` in
ordine, ognuno in `db.transaction()` come `scripts/migrate.ts`, inserisce
righe realistiche prima della migrazione nuova, la applica due volte e prova
i vincoli con insert che devono fallire. Shim nell'harness, mai nei `.sql`:
la tabella `__applied_migrations (filename text PRIMARY KEY, checksum text)`,
`CREATE SCHEMA auth` con una `auth.uid()` che restituisce `NULL::uuid`, e una
`digest(text, text)` SQL al posto di `pgcrypto`. Se c'è un Postgres 16
locale, meglio quello.

**Bootstrap su un DB inizializzato senza runner.** Il runner marca tutto
come applicato se `__applied_migrations` è vuota e `document_kind` esiste. A
mano: `INSERT INTO __applied_migrations (filename, checksum)` dei soli file
davvero presenti nel DB, verificati prima; marcarne uno non eseguito lascia
lo schema incompleto in silenzio.

## Transazioni multi-document = correttezza, non ottimizzazione

Operazioni che aggiornano 2+ record DB che devono restare consistenti
(es. void flow: VOID + mark SALE come VOID_ACCEPTED) **devono** essere
wrappate in `db.transaction()` da subito. Mid-operation failure senza transazione
= stato inconsistente silenzioso, difficile da rilevare e doloroso da riparare.

Esempi nel codice: `void-service.ts`, `receipt-service.ts`.

---

## Drizzle raw `sql\`\``templates:`Date` va pre-serializzato

Dentro `db.update().set({...})` e `eq(col, value)` Drizzle conosce il tipo della
colonna e converte JS value nel formato Postgres corretto. Dentro `` sql`...${value}...` ``
**non ha contesto del tipo**: il valore va a postgres-js, che per non-primitive
(`Date`, `Buffer` custom, oggetti) cade sul path di encoding testuale
(`.str(x) → Buffer.byteLength(x)`) e crasha con:

```
TypeError: The "string" argument must be of type string or an instance of
Buffer or ArrayBuffer. Received an instance of Date
```

(Regressione `SCONTRINOZERO-TEST-7`, 14 giorni nascosta nel flow "Verifica
connessione" AdE.)

**Pattern obbligato per `Date` in ` sql` ``:**

```typescript
sql`date_trunc('milliseconds', ${col}) = ${date.toISOString()}::timestamptz`;
```

ISO string + cast esplicito (`::timestamptz`, `::timestamp`, `::date` in base
al tipo). La precisione al millisecondo è preservata.

**Test di regressione obbligato:** rendere il fragment con `PgDialect.sqlToQuery()`
e asserire che nessun `Date` finisca tra i `compiled.params`. I mock di `.where()`
in stile `vi.fn().mockReturnValue({ returning })` non catturano il bug perché
bypassano l'encoding di postgres-js.

**Smoke test post-deploy:** per path DB introdotti ex novo (nuovi bottoni AdE,
recovery flow, batch jobs) cliccare almeno una volta su sandbox subito dopo il
tag. I 2400+ unit test verdi non garantiscono che postgres-js sappia binare i
parametri reali.

### Subquery correlata nella lista della SELECT: la colonna esterna esce nuda

In una `select({...})` su una tabella sola Drizzle rende le colonne **senza**
tabella: `${commercialDocuments.id}` diventa `"id"`. Dentro una subquery
correlata sulla stessa tabella (`EXISTS (SELECT 1 FROM ... AS r WHERE
r.x = ${commercialDocuments.id})`) quel `"id"` si risolve sullo scope interno,
cioè su `r.id`, e la condizione è sempre falsa. Nessun errore, nessun test con
il DB mockato se ne accorge: è successo alla guardia "niente annullo di una
vendita resa", verificata su PGlite prima del merge.

**Pattern:** nominare la tabella esterna, `${commercialDocuments}.id`
(→ `"commercial_documents".id`, invisibile dentro la subquery aliasata).
**Test:** rendere il frammento con lo schema vero (`new
QueryBuilder().select(...).toSQL()`) e asserire la correlazione — esempio in
`src/lib/receipts/returned-quantities.test.ts`. E il frammento va costruito in
una funzione, non a livello di modulo: molti test mockano `drizzle-orm` con un
`sql` che non è una funzione, e un `sql` al caricamento li rompe all'import.

---

## Race condition multi-riga: constraint DB > application lock

Per operazioni duplicate concorrenti (es. doppio VOID dello stesso SALE), la
soluzione robusta è un **constraint DB** (UNIQUE, partial index), non un lock
applicativo. Il DB garantisce atomicità; il codice è TOCTOU-vulnerabile.

Pattern:

1. `UNIQUE INDEX ... WHERE col IS NOT NULL` in migrazione
2. Insert con `onConflictDoNothing()`
3. Se `returning` è vuoto, discriminare il caso "stessa key" (idempotency) da
   "key diversa, stessa riga target" (race) via query separata
