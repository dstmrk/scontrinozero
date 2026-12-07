---
name: react-patterns
description: Use when writing React 19 / Next.js 16 UI in src/app/ or src/components/ and the question is layout or rendering: dot-named routes (.well-known, feed.xml, llms.txt), overflow from user text (min-w-0), progressive disclosure above a CTA, focus in composite fields, a slow page blocked by a top-level await (streaming shell).
---

# react-patterns

## Route con un punto nel nome: `.well-known/`, `feed.xml`, `llms.txt`

Un segmento che inizia con `.` **non** viene ignorato dall'App Router: lo
scanner di Next scarta solo le parti che iniziano con `_`
(`ignorePartFilter: (part) => part.startsWith('_')` in
`next/dist/build/route-discovery.js`). Quindi
`src/app/.well-known/security.txt/route.ts` è una route valida e compare come
`ƒ /.well-known/security.txt` nell'output di `npm run build` — niente rewrite
in `next.config.ts`, niente file statico in `public/`. Vale anche per i test:
il glob `src/**/*.test.ts` di Vitest **trova** i file dentro la dot-directory
(verificabile con `npx vitest list | grep well-known`).

Due cose da ricordare quando aggiungi una route del genere:

- se deve rispondere sul dominio marketing, va aggiunta a
  `MARKETING_ONLY_ROUTES` in `src/proxy.ts`, altrimenti il middleware la
  rimbalza 307 su `app.*` e lì la route risponde 404;
- il proxy matcher esclude per nome alcuni file (`robots.txt`, `sitemap.xml`,
  `sw.js`, …): controlla la regex prima di assumere che il middleware giri.

Verifica dell'emissione, dopo il build:

```bash
grep -o '"/\.well-known[^"]*"' .next/app-path-routes-manifest.json
```

---

## Scroll orizzontale da testo utente: `min-w-0` sul **contenitore**

`truncate` (= `overflow:hidden` + `text-overflow:ellipsis` +
`white-space:nowrap`) **taglia il testo ma non riduce la larghezza
intrinseca**: con `nowrap` il min-content del blocco resta l'intera stringa.
Se un antenato dimensiona sulla min-content, la vista si allarga lo stesso.

Due amplificatori, entrambi presenti in `DialogContent`
(`src/components/ui/dialog.tsx`):

1. **grid item** → `min-width: auto` di default, quindi la sua automatic
   minimum size è la min-content: il track cresce oltre `sm:max-w-lg`;
2. **`overflow-y-auto`** → per spec `overflow-x: visible` calcola `auto`, così
   lo sfioramento diventa una **barra di scorrimento orizzontale** dentro la
   modale invece di un overflow invisibile.

`min-w-0` sul flex item interno **non basta**: va messo sul figlio del grid
(o del flex) che contiene il testo.

```tsx
// ❌ scrolla in orizzontale con descrizioni lunghe
<DialogContent className="overflow-y-auto sm:max-w-lg">
  <div className="divide-y rounded-md border">
    <div className="flex justify-between">
      <div className="min-w-0 flex-1">
        <p className="truncate">{line.description}</p>

// ✅ il track del grid non supera la modale
<DialogContent className="overflow-y-auto sm:max-w-lg">
  <div className="min-w-0 divide-y rounded-md border">
    <div className="flex justify-between">
      <div className="min-w-0 flex-1">
        <p className="font-medium break-words">{line.description}</p>
```

Note operative:

- Su una vista di **dettaglio** preferisci `break-words` a `truncate`: niente
  `nowrap` (min-content = parola più lunga) e la descrizione resta leggibile
  per intero. `break-words` da solo non abbassa la min-content sotto la parola
  più lunga → serve comunque `min-w-0` sul contenitore.
- Testo utente senza spazi (codici prenotazione, SKU) sfora anche **senza**
  flex/grid: su ogni `<p>` che rende input utente in una card a larghezza
  fissa serve `break-words` (es. `src/app/r/[documentId]/page.tsx`).
- `DialogFooter` è `sm:flex-row` e i `Button` sono `shrink-0 whitespace-nowrap`:
  oltre i 3 bottoni la somma supera i 512px di `sm:max-w-lg` → aggiungi
  `flex-wrap`.
- **jsdom non fa layout** (`scrollWidth` è sempre 0): i test presidiano le
  classi, la misura vera si fa in Chromium headless
  (`chrome --headless --dump-dom` con uno script che confronta `scrollWidth`
  e `clientWidth`).

---

## Progressive disclosure sopra un CTA: riserva lo spazio, non gatelare il render

Un'affordance opzionale resa condizionale (`{cond && <button>+ Opzione</button>}`)
è gratis solo se `cond` non ha niente a che vedere col bottone primario sotto.
Quando **la stessa condizione** che la fa comparire abilita anche il CTA, i due
cambiamenti avvengono nello stesso frame: il CTA si accende **e** scende di una
riga, proprio mentre il pollice ci sta arrivando sopra. È un mis-tap
sistematico, non occasionale — su mobile il dito parte prima che il frame sia
dipinto.

Era il caso dello sconto di riga in cassa: `canAdd = amountCents > 0` gatelava
il link `+ Sconto su questo articolo` **e** l'attributo `disabled` del bottone
`Aggiungi` subito sotto. La prima cifra dell'importo faceva le due cose insieme.

```tsx
// ❌ il CTA scende di una riga nello stesso frame in cui si abilita
{
  unlocked && !open && canAdd && (
    <button onClick={() => setOpen(true)}>+ Sconto su questo articolo</button>
  );
}
<Button disabled={!canAdd}>Aggiungi</Button>;

// ✅ lo spazio è già occupato: cambia solo lo stato del link
{
  unlocked && !open && (
    <button
      disabled={!canAdd}
      onClick={() => setOpen(true)}
      className="disabled:pointer-events-none disabled:opacity-40 …"
    >
      + Sconto su questo articolo
    </button>
  );
}
<Button disabled={!canAdd}>Aggiungi</Button>;
```

`disabled:pointer-events-none disabled:opacity-40` è la convenzione già usata
da `src/components/ui/button.tsx` e da `NumericKeypad`: un `<button>` nativo
disabilitato ignora già il click, la classe serve a spegnere anche l'hover.
Effetto collaterale gradito: la feature diventa **visibile prima** di essere
usabile, che è discovery gratuita per una funzione di piano.

Note operative:

- Il gate di **piano** (`discountsUnlocked`) resta sul render: quella riga non
  deve occupare spazio per chi non può usarla, e lì nessun CTA si muove perché
  la prop non cambia mai durante la sessione. La distinzione è: gate stabile →
  render condizionale; gate che commuta durante l'interazione → `disabled`.
- **jsdom non fa layout**: il proxy verificabile è l'indice del CTA fra i
  fratelli prima e dopo il cambio di stato
  (`src/components/cassa/cassa-client.test.tsx`).

---

## Campo composito non nativo: il focus al clic lo gestisci tu

Un "campo" fatto di un display e di bottoni (il `NumericKeypad` della cassa)
non ha un `<input>` a cui un `<label>` possa passare il focus. Due trappole:

- **Il display va dentro il contenitore focusabile**, non accanto: il clic sul
  display diventa un clic dentro la toolbar e l'anello `focus-within` racchiude
  l'intero campo. Un `onClick` su uno `span` accanto sarebbe un elemento
  statico interattivo (jsx-a11y).
- **Safari macOS non dà il focus ai `<button>` al clic.** Contare sul focus
  nativo del bottone vuol dire che, in Safari, la cifra cliccata entra ma la
  tastiera fisica continua a scrivere nel campo di prima. Il contenitore porta
  il focus su di sé se `!contains(document.activeElement)`, senza rubarlo a un
  bottone che lo ha già.

Nei test `fireEvent.click` **non sposta il focus** (jsdom non lo fa al
mousedown): il test fissa il focus altrove con `.focus()`, clicca, e verifica
`toHaveFocus()` sul contenitore. Per un controllo esterno che deve passare il
focus al campo (Invio nella descrizione) esponi un handle stretto con
`useImperativeHandle` (`{ focus }`), non il nodo DOM.

---

## Pagina lenta: un `await` in cima blocca tutto l'HTML

Una RSC che fa `const [a, b] = await Promise.all([…])` prima di ritornare JSX
non spedisce **un byte** finché non c'è l'ultimo dato: il guscio, il titolo e i
selettori restano fermi dietro la query più lenta. È il default facile e sbagliato
ogni volta che una pagina aggrega più letture indipendenti.

La forma corretta è: la pagina non `await`a nessuna lettura, e ogni lettura vive
in un **server component asincrono a sé** dentro il proprio `<Suspense>`. Next
manda in streaming ogni blocco appena la sua query risponde.

```tsx
// La pagina si risolve subito: qui non si await-a nessuna query.
export default async function AdminPage({ searchParams }) {
  const range = parseAnalyticsRange((await searchParams).range, "7d");
  return (
    <>
      <RangeTabs active={range} />
      <Suspense fallback={<KpiSkeleton count={3} sparklines={1} />}>
        <UserKpisSection range={range} />
      </Suspense>
      <Suspense fallback={<TableSkeleton title="Utenti paganti" />}>
        <PaidUsersSection />
      </Suspense>
    </>
  );
}
```

Quattro cose che si imparano solo sbagliandole:

- **`<Suspense>` non produce un nodo DOM.** I suoi figli restano figli
  _diretti_ del contenitore: si può quindi tenere la `grid` nella pagina e
  mettere i boundary dentro, e le card si sostituiscono una a una senza
  wrapper intermedi che rompano la disposizione.
- **Lo skeleton deve avere l'altezza del contenuto vero**, non "più o meno".
  Un fallback che disegna una sparkline su tutte e tre le card quando solo una
  ce l'ha produce un salto di layout all'arrivo dei dati — cioè esattamente il
  fastidio che lo skeleton esisteva per evitare. Titolo e descrizione vanno
  mostrati **reali** (sono noti a render time): dicono cosa sta arrivando.
- **Le sezioni stanno in un file separato** (`sections.tsx`), non inline nella
  pagina: è ciò che le rende testabili come funzioni. Perché e come →
  `testing-patterns`.
- **L'ordine dei boundary è l'ordine di esecuzione** quando a valle c'è una
  coda (vedi sotto): React invoca i figli nell'ordine dell'albero, quindi
  spostare una sezione più in alto la fa comparire prima.

### Streaming non riduce il carico: mettere un tetto a monte

Sei boundary indipendenti significano sei query che partono insieme, e con un
pool condiviso (10 connessioni in `src/db/index.ts`, le stesse che servono la
cassa) una pagina secondaria può prendersene la maggioranza. Se le query sono
già costose — nel pannello amministratore nessuna può usare un indice, perché sono
tutti prefissati `business_id` — il parallelismo peggiora il problema invece di
risolverlo.

`runAdminRead` in `src/server/admin-sql.ts` è il pattern: un semaforo di modulo
che lascia passare **una** lettura per volta, coda FIFO, rilascio in `finally`
(un timeout Postgres non deve poter lasciare la pagina bloccata per sempre). Il
tempo totale resta la somma delle query; quello che cambia è che si vede
arrivare la pagina un pezzo alla volta invece di fissare il bianco. Il tetto
compra prevedibilità sul pool, non latenza — ed è la scelta giusta quando la
pagina lenta non è il prodotto.

---
