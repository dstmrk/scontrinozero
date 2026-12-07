---
name: testing-patterns
description: Use when writing or fixing Vitest tests and something misbehaves: flaky tests under shuffle and isolate:false, adding a rate limit to an action that already has tests, mocks after refactoring queries into a JOIN, Drizzle transaction mocks, asserting on sql`` queries, fake timers with waitFor/findBy, transitions and never-resolved promises, async server components, fast-check property tests.
---

# testing-patterns

## Property test con `fast-check`

Un esempio scritto a mano prova i casi a cui chi ha scritto il codice ha già
pensato: se l'autore è un agente, test e codice condividono gli stessi punti
ciechi. Un property test enuncia un'invariante e lascia a `fast-check` il
compito di smentirla su input generati. Lo standard è
`src/lib/receipts/receipt-totals.property.test.ts`, nato dall'articolo del
team Claude Code sulla verifica (novembre 2026).

Quando conviene, e quando no:

- **Sì** dove esiste un'invariante enunciabile senza ripetere la formula di
  produzione: concordanza fra funzioni che devono dare lo stesso numero,
  additività, round-trip (serializza → deserializza), idempotenza
  (`normalizeEmail` due volte), un oracolo indipendente (l'IVA esatta è
  `T·r/(100+r)`, qualunque sia il modo in cui la produzione la arrotonda).
- **No** se l'unico modo di scrivere l'atteso è ricalcolarlo con la stessa
  formula: è una tautologia che passa anche con la formula sbagliata. E no
  al posto degli oracoli HAR: quelli sono il contratto AdE, la proprietà è la
  rete intorno.

Tre regole che il primo file ha imparato:

- **Genera in unità intere, converti dopo.** Centesimi e millesimi interi,
  poi `/ 100` e `.toFixed(2)` per la forma DB. Così il test conosce il valore
  esatto e lo spazio generato coincide con ciò che lo schema Zod accetta: un
  generatore più largo dello schema produce controesempi che in produzione
  non arrivano mai.
- **Il seed resta casuale.** Una proprietà vera per costruzione non è
  flaky: un rosso è un bug, e `fast-check` stampa seed, path e controesempio
  minimo. Si riproduce con `fc.assert(prop, { seed, path })`. Non fissare un
  seed per "stabilizzare": spegne l'esplorazione che è il motivo del test.
- **Fai la mutation check prima di committare.** Rompi a mano la produzione
  nei modi che la proprietà dichiara di prendere (nel file canonico:
  arrotondamento per documento, IVA sul lordo non scontato, sconto per unità)
  e guarda il rosso. Se non arriva, la proprietà è decorativa.

Un controesempio che smentisce una proprietà che **credevi** vera è un
finding, non un test da ammorbidire: diventa un'issue (regola 33), e la
proprietà si restringe solo se l'invariante era sbagliata davvero.

---

## Test instabile: causa o cancellazione

Un test che a volte passa insegna a rilanciare invece che a correggere, e
dopo la terza volta nessuno legge più quel rosso. Davanti a un flake le
mosse ammesse sono due:

1. **Trovare la causa** e correggerla nel test o nel codice. Le cause già
   viste in questo repo stanno nelle sezioni su `waitFor`, fake timer e
   action mai risolte qui sotto.
2. **Se la causa non si trova, cancellare il test** e scrivere nel corpo
   della PR quale contratto proteggeva e perché non è stato possibile
   renderlo deterministico. Se la cancellazione fa scendere il file sotto
   l'80%, vale la regola di `test-audit` (prova al confine giusto o codice
   morto), mai l'`exclude`.

Non sono mosse: `it.skip`/`describe.skip` (li boccia già
`sonarjs/no-skipped-tests`), un `setTimeout`/`sleep` per "dare tempo", un
`{ timeout }` per-asserzione, `retry` in `vitest.config.ts` o `--retry` sulla
riga di comando. Nascondono il problema senza toglierlo, e il retry lo
nasconde a tutta la suite.

---

## Aggiungere un rate limit a un'action già testata

Il gate nuovo è un early-return prima delle query: una suite che chiama
l'action più volte con lo stesso utente lo fa scattare, e i
`mockResolvedValueOnce` non consumati passano al test successivo
(`vi.clearAllMocks()` non svuota le code `*Once`). Mocka `@/lib/rate-limit`
in ogni suite che esercita l'action (anche `X.<parte>.test.ts`) e, con
`vi.resetAllMocks()`, reimposta nel `beforeEach` il default
`{ success: true }`. Lancia la suite intera, non il file.

## Test instabile sotto shuffle e `isolate: false`

I file di un worker condividono moduli, `globalThis`, jsdom e
`node_modules`; i test dentro un file girano in ordine casuale.
`tests/reset-between-files.ts` azzera quel che si può. Un rosso "a caso" si
riproduce col seed stampato in testa (`--sequence.seed=<seed>`); se il file
da solo passa è un leak fra file (`npx vitest doctor`, poi l'ordine esatto
del worker con `--no-file-parallelism`). Le forme viste:

- un `describe` che funziona perché quello prima ha lasciato pronto un mock:
  `mockReset()` in testa al file, ogni blocco dichiara ciò che legge;
- un override che sopravvive: default di modulo in `vi.fn(impl)` e
  `vi.resetAllMocks()` nel `beforeEach`;
- env letto all'import: re-import dopo `vi.resetModules()` in ogni test,
  `vi.stubEnv` e `vi.unstubAllEnvs()` in `afterEach`; la coverage dei branch
  che cambia col seed è il sintomo;
- un SDK vero con stato di processo (Sentry): mocka la config, o il test va
  in `REAL_SDK_TESTS`;
- proprietà aggiunte a `window` o `navigator`: le cancella chi le crea, in
  `afterEach`, o `vi.stubGlobal`.

## Aggiornare mock quando si introducono JOIN

Quando si refactora N query separate in un JOIN, **tutti** i file di test che
chiamano (anche indirettamente) la funzione devono aggiornare i mock. Pattern
da cercare:

- Mock di `@/db` con chain `select().from().where().limit()` senza `innerJoin`
- Funzioni nel codice sotto test che chiamano `checkBusinessMembership` o simili
  **senza mockare `@/lib/server-auth`** → usano la funzione reale, quindi la
  sua query e il mock di `@/db/schema` del test (spesso tabelle-stringa)

Fix: allineare il mock chain alla query nuova (`innerJoin` sì o no, quante
`mockLimit.mockResolvedValueOnce`) e aggiungere al mock di `@/db/schema` ogni
tabella che la funzione reale ora legge. In alternativa: mockare sempre
`@/lib/server-auth` nei test delle server actions che usano il controllo.

**Cerca in tutte le suite del modulo, non in un file solo.** Un modulo può
avere più suite colocate (`X.test.ts`, `X.<parte>.test.ts`), ognuna con mock
propri di `@/lib/server-auth` e `@/db/schema`. Quando `checkBusinessOwnership`
è diventato `checkBusinessMembership` (issue #1099) un grep limitato a `src/`
ne ha lasciati indietro sei, che allora stavano in `tests/unit/` (consolidata
a novembre 2026), emersi solo al
giro completo della suite. Un mock senza default (`vi.fn()`) che rispondeva
`undefined`, trattato come "autorizzato" dal vecchio `if (error)`, con un
controllo che restituisce un oggetto va invece sostituito con un default
esplicito.

**La riga di membership porta il ruolo.** I test che usano il controllo vero
(es. `src/server/onboarding-actions.test.ts`) accodano a `mockLimit` la riga
che `business_members` restituirebbe. Prima del ruolo bastava `[{ id }]`:
qualunque riga voleva dire "autorizzato". Con `checkBusinessOwner`
(`src/lib/business-permissions.ts`) una riga senza `role` è un non-titolare,
e 98 test sono diventati rossi insieme. La fixture va scritta come la
query la produce, `{ memberId, role: "owner" }`; dove la stessa riga fa da
risultato anche per altre query si aggiunge il ruolo accanto a `id` invece
di toglierlo.

**Niente import statico di un modulo che importa `@/db`.** Un
`import { OWNER_ONLY_MESSAGE } from "@/lib/business-permissions"` in cima a un
test con `vi.mock("@/db", () => ({ … mockSelect … }))` fa caricare il modulo,
e con lui la factory di `@/db`, prima che `mockSelect` sia inizializzata:
`ReferenceError: Cannot access 'mockSelect' before initialization` e zero
test raccolti. Si importa dentro il test,
`const { OWNER_ONLY_MESSAGE } = await import("@/lib/business-permissions")`,
oppure si dichiarano i mock in `vi.hoisted`.

**Una costante letta al caricamento non va presa da un modulo che i test
mockano.** `forMember` (`src/lib/business-permissions.ts`) costruisce al
load un `Set` di messaggi d'errore. Con due di quei messaggi esportati da
`@/lib/server-auth`, ogni suite che mocka `@/lib/server-auth` senza quelle
costanti e carica il modulo vero (le action, decine di file) avrebbe
fallito all'import: il mock di `vi.mock` lancia su un export mancante appena
lo si legge. Le costanti stanno in `src/lib/ade/error-messages.ts`, che
nessun test mocka; prima di leggere un export al load, cerca
`vi.mock("<modulo>"` nei test.

Cerca file affetti con:
`grep -rn "FAKE_PROFILE\|Ownership check" tests/ src/ --include="*.test.ts"`

Un secondo `.leftJoin()` sulla stessa chain rompe i mock che restituiscono
`{ where }` dal primo: fai restituire al mock di `leftJoin` sia `leftJoin`
che `where`, così regge N join.

**Query condizionale accodata a `mockReturnValueOnce`.** Se il codice aggiunge
una query che parte solo in certi casi (es. i resi di una pagina solo se la
pagina ha vendite), le sequenze `mockReturnValueOnce` esistenti si
disallineano: la query nuova consuma il builder pensato per la successiva, e
l'errore compare in un test diverso (`leftJoin is not a function`). Fix: in
`beforeEach` una `mockImplementation` di default con il risultato "vuoto"
della query nuova, che vale quando la coda è esaurita; nei test con più
chiamate in sequenza accoda esplicitamente il builder vuoto fra una chiamata e
l'altra. Ricorda che `Promise.all([f(), g()])` chiama `select()` nell'ordine
in cui le funzioni arrivano al primo `await`. Esempio:
`src/server/storico-actions.test.ts` (`makeReturnsBuilder`).

---

## Mock Drizzle con `transaction`: il callback riceve `tx`, non `db`

Quando il codice usa `db.transaction(async (tx) => { tx.update(...) })`, i test
devono aggiungere `transaction` al mock di `getDb()` come passthrough:

```typescript
const mockTransaction = vi.fn();
mockTransaction.mockImplementation(async (fn) =>
  fn({ select: mockSelect, insert: mockInsert, update: mockUpdate }),
);
```

Senza, il codice chiama `db.transaction(undefined)` → TypeError silenzioso.

---

## Attese asincrone: fake timer, transition, promise mai risolte

- **Sotto `vi.useFakeTimers()` `waitFor` e `findBy*` restano appesi**: RTL
  riconosce solo i fake timer di Jest. Flush con
  `tests/_helpers/flush-fake-timers.ts`; se l'update è sincrono non serve
  niente.
- **Il tetto di `waitFor`/`findBy*` è `asyncUtilTimeout`** (5 s in
  `tests/setup.ts`), non `testTimeout`. Niente `{ timeout }` per asserzione:
  un test che consuma il tetto intero aspetta qualcosa che non arriva.
- **Un bottone montato dentro una transition è nel DOM e ancora `disabled`**:
  `findByRole` lo trova, il click cade nel vuoto. Prima del click,
  `await waitFor(() => expect(btn).not.toBeDisabled())`.
- **Una promise mai risolta tiene in pending i test successivi**: in React 19
  le transition async aperte sono legate fra loro anche fra root diverse.
  Per provare il pending usa una promise che il test risolve prima di uscire.

## Assert su una query Drizzle: `String(sql\`…\`)` non guarda niente

Un template `sql` è un **oggetto**, non una stringa: il testo vive nei
`queryChunks`. `String(query)` restituisce `"[object Object]"`, quindi

```ts
// ❌ SBAGLIATO — passa sempre, anche quando la stringa cercata c'è
expect(String(mockExecute.mock.calls[0][0])).not.toContain(
  "commercial_documents",
);
```

è un test che **non fallisce mai**: nessun `toContain` può trovare nulla in
`"[object Object]"`. Un `not.toContain` scritto così sembra proteggere una
query e non guarda niente; il gemello `toContain` almeno fallisce subito, ed è
così che il buco è venuto fuori.

Il testo vero si ottiene attraversando i chunk — anche quelli dei frammenti
`sql` annidati (`lineCentsSql`, `trialExpiresAtSql`) — con l'helper condiviso
`tests/_helpers/sql-text.ts`:

```ts
import { sqlTextOf } from "../../tests/_helpers/sql-text";

const queried = sqlTextOf(mockExecute.mock.calls[0][0]);
expect(queried).toContain("profiles");
expect(queried).not.toContain("commercial_documents");
```

Serve per verificare **cosa** una query tocca (una tabella, `now()`), mai la
sua forma esatta: l'output include la struttura interna di Drizzle, che non è
un contratto pubblico. Esempi canonici:
`src/server/admin-metrics.test.ts`, `src/server/admin-directory.test.ts`.

## Pagina in streaming: RTL non renderizza i server component asincroni

`react-dom` lato client non sa invocare un `async function Component()`, quindi
una pagina fatta di `<Suspense>` + sezioni asincrone non è renderizzabile da
Testing Library: `render(await Page(...))` esplode appena React incontra la
prima sezione. E anche se funzionasse, RTL renderizza tutto in un colpo solo —
lo streaming, che è il comportamento da verificare, non è osservabile.

Il taglio che funziona è **due file di test per due contratti diversi**:

1. **Le sezioni** (`sections.tsx`, un file a parte proprio per questo) si
   invocano come funzioni: `render(await AdminUserKpisSection({ range }))`
   ritorna JSX ordinario. Lì si testano contenuto, degrado a `{ error }` e
   propagazione dei parametri.
2. **La pagina** si testa **strutturalmente**, senza renderla: si ispeziona
   l'albero di elementi che ritorna, contando le sezioni e verificando che ognuna
   stia dentro un `<Suspense>` con un `fallback` non nullo. Le sezioni si
   mockano con stub sincroni.

L'assertion che vale davvero è che la pagina si risolva **senza aver invocato
nessuna sezione**: è la prova che non attende nessuna query e che il guscio
parte subito. Se qualcuno rimette un `await getQualcosa()` in cima alla pagina,
quel test diventa rosso mentre tutti gli altri restano verdi.

```tsx
const { mockInvoked } = vi.hoisted(() => ({ mockInvoked: [] as string[] }));
vi.mock("./sections", () => ({
  AdminUserKpisSection: () => mockInvoked.push("utenti") && null,
  // …
}));

it("non invoca nessuna lettura prima di restituire il guscio", async () => {
  mockInvoked.length = 0;
  const tree = await AdminPage({ searchParams: Promise.resolve({}) });
  expect(mockInvoked).toEqual([]);
  expect(isValidElement(tree)).toBe(true);
});
```

Esempi canonici: `src/app/admin/page.test.tsx` (strutturale, con il walker
`collectSections`), `src/app/admin/sections.test.tsx` (contenuto).
