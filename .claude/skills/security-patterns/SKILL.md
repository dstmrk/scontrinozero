---
name: security-patterns
description: Use when implementing or reviewing a security-sensitive boundary: auth links and token_hash, anti-enumeration, rate limits and Turnstile double-gating, decimal validation, external SDK calls (try/catch to 503), Record lookups on user keys, encrypted fields during key rotation, optimistic locks after slow external calls, CSP, authorization outside layouts, Sentry Logs redaction, process-wide singletons.
---

# security-patterns

## Retry + backoff per operazioni che lasciano orphan state

Operazioni che (a) sono irreversibili su partial success, (b) possono fallire
transient (network blip, external timeout), (c) lasciano lo stato inconsistente
in failure (es. Supabase auth user delete con orphan che blocca re-register)
devono avere:

- 3 retry con exponential backoff (500 ms → 1 s → 2 s)
- `logger.error({ critical: true }, ...)` dopo esaurimento retries
- Comment che documenta il **manual cleanup** richiesto se i retries falliscono

Silent failure qui è peggio di un errore visibile: l'utente resta bloccato
senza signal actionable.

---

## Link di auth spediti da noi: `token_hash` sul nostro dominio

Un link generato con `admin.generateLink` **non è PKCE**. Il suo
`action_link` passa da GoTrue `/auth/v1/verify`, che consuma il token e
rimanda a `redirect_to` con la sessione nel **fragment**
(`#access_token=…`). Il fragment non arriva mai al server: `/callback`, che
cerca `?code=`, vede un link "scaduto" anche quando il token era valido.
Così il reset password è rimasto rotto per tutti dal 30/05 al 05/11/2026; i
log auth mostravano `/verify` 303 con `action: login` subito prima del
fallimento.

Regola: dal risultato di `generateLink` si usa solo
`properties.hashed_token`, e il link si costruisce sull'host dell'app:
`https://<app>/reset-password/confirm?token_hash=…`.

**Il token lo consuma un POST, mai una GET.** Le caselle aziendali
(Microsoft Defender Safe Links, Mimecast, Proofpoint, antivirus con
prefetch) aprono i link delle email prima dell'utente. Una GET che chiama
`verifyOtp` brucia il token monouso e lascia la sessione nei cookie dello
scanner; al click vero l'utente vede "link scaduto", a ogni nuova email
(issue #1159). Per questo la pagina di conferma non chiama Supabase e
mostra un pulsante; il server action `confirmPasswordReset`
(`src/server/auth-actions.ts`) chiama `verifyOtp({ type: "recovery",
token_hash })` e porta a `/reset-password/update`. Una pagina che porta un
token nella query ha anche: `robots` noindex, `referrer: "no-referrer"`
nei metadata, ed è `NetworkOnly` nel service worker (`src/sw.ts`), che
altrimenti la salverebbe in CacheStorage con il token nella chiave.

Firma nei log auth di Supabase: verify riuscito pochi secondi dopo
`generate_link` da un IP che non è quello dell'utente, poi `403 One-time
token not found` al click vero.

Un nuovo link di auth spedito da noi (magic link, email change) segue lo
stesso schema: pagina di atterraggio senza effetti, pulsante, POST che
consuma il token, ciascuno con i suoi test.

I link che GoTrue spedisce da sé (signup via `signUp` dal client server)
restano PKCE: `/verify` torna con `?code=` e `/callback` li scambia con
`exchangeCodeForSession`.

Costruire il link sul nostro host rende inutile il vecchio check
sull'hostname dell'`action_link`, tolto. Se un giorno si spedisce di nuovo
un URL ricevuto da un servizio esterno, si valida con `new URL()` e
confronto esatto di `protocol` e `hostname`, mai `startsWith`
(`https://mio.dominio.it.attacker.tld/` passa un prefix check).

---

## Decimal precision: API layer, non solo DB

Le colonne `numeric(10,2)` e `numeric(10,3)` silenziosamente arrotondano/troncano
valori overscale. L'API layer deve rigettare input con troppe decimali (Zod
`.refine`):

```typescript
(v) => parseFloat(v.toFixed(2)) === v; // 2 dp
(v) => parseFloat(v.toFixed(3)) === v; // 3 dp
```

Il roundtrip via stringa gestisce correttamente IEEE-754 noise.

❌ NON usare `Number.isInteger(Math.round(v * 100))` — `Math.round` torna sempre
intero, quindi il check è vacuously true e non rigetta nulla.

---

## Wrap external SDK calls (Stripe, AdE, ...) in try-catch — sempre

Errori non catchati da `stripe.customers.create()`, ecc. si propagano come 500
non gestiti senza log context. Pattern corretto:

```typescript
try {
  result = await stripe.someMethod(...);
} catch (err) {
  logger.error({ err, userId }, "Stripe <operation> failed");
  return Response.json(
    { error: "Servizio temporaneamente non disponibile." },
    { status: 503 }
  );
}
```

Usare 503 (non 500) per unavailability transient di servizi esterni.

---

## Anti-enumeration: anche il throw deve convergere sulla stessa risposta

Un path anti-enumeration è una promessa: qualunque cosa succeda, il chiamante
vede la stessa cosa. È facile mantenerla sui rami che si scrivono a mano e
perderla su quello che non si vede — l'eccezione.

Gli SDK auth hanno **due** canali di errore e solo uno è ovvio. GoTrue via
`supabase.auth.*` ritorna `{ error }` quando _rifiuta_ (email inesistente, già
confermata) ma **lancia** sui guasti di rete. Se il throw risale, Next sostituisce
il redirect con l'error boundary: pagina diversa, quindi risposta diversa, quindi
oracolo. L'attaccante non deve nemmeno indovinare il messaggio — gli basta
distinguere due schermate.

```typescript
async function sendConfirmationEmail(email: string): Promise<void> {
  try {
    const { error } = await supabase.auth.resend({ type: "signup", email });
    if (error)
      logger.warn({ errorClass: classifySupabaseAuthError(error) }, "...");
  } catch (err) {
    logger.warn({ err }, "..."); // il chiamante reindirizza comunque
  }
}
```

L'helper **ingoia l'esito di proposito**: non ritorna un booleano "inviata".
Un valore di ritorno è una tentazione a ramificare, e il primo `if (!ok)` che
qualcuno aggiunge riapre il buco.

Due corollari:

- **Non ritornare presto dal ramo "esiste già".** Un ramo che salta la chiamata
  di rete risponde molto più in fretta di quello normale, e il tempo è un canale
  come un altro. Fare comunque il round trip stringe l'oracolo di timing, oltre
  a essere l'unico modo perché il redirect dica la verità (vedi sotto).
- **Se la pagina di arrivo afferma qualcosa, l'affermazione va resa vera.**
  `/verify-email` dice "ti abbiamo inviato un'email": mandarci un utente senza
  aver inviato nulla lo lascia ad aspettare per sempre. Il pre-check di `signUp`
  su email già registrata rispedisce la conferma proprio per questo — per
  un'email già confermata GoTrue rifiuta da solo, quindi il path non diventa un
  modo per molestare un utente reale.

---

## Lookup `Record` con key user-controlled: Set/type guard, mai `record[input]`

Route dinamiche (`/per/[slug]`, `/help/[slug]`, ...) che fanno lookup su
`Record<Slug, T>` con key da `params`: `record[slug as Slug]` permette ai nomi
del prototype chain (`__proto__`, `constructor`, `toString`, `hasOwnProperty`)
di risolvere come truthy, bypassando `notFound()` e generando 500 server-side
(`category.relatedHelp.map(...)` esplode su un oggetto prototype).

Pattern obbligato:

```typescript
const VALID_SLUGS: ReadonlySet<string> = new Set(slugs);

export function isValidSlug(slug: string): slug is Slug {
  return VALID_SLUGS.has(slug);
}

// route handler
if (!isValidSlug(slug)) notFound();
const item = records[slug]; // type-safe, no prototype risk
```

`Object.hasOwn(record, slug)` è alternativa valida ma meno espressiva.
Aggiungere sempre test mirati per i 4 nomi del prototype chain.

---

## CSP: lezioni dal rollout (completato)

Il rollout è già attivo in `src/lib/security-headers.ts`. Le lezioni residue
da preservare:

- **`Content-Security-Policy` enforce solo in production**, Report-Only in
  dev/test (Next.js dev usa `eval()`, l'enforce senza `'unsafe-eval'` rompe HMR).
  Scelta header in `buildSecurityHeaders` in base a `process.env.NODE_ENV`.
- **`'unsafe-inline'` su `script-src`** OK se mitigato da `safeJsonLd()` in
  `src/components/json-ld.tsx` (escape `<>&`) e payload statici a build time.
  Il valore di sicurezza è nell'**allowlist di origin**, non nel divieto di inline.
- **Anti-pattern:** nonce-based su `script-src` — incompatibile con SSG largo
  marketing (il nonce dev'essere per-request, le pagine SSG sono cached).
- **Security headers in modulo testabile separato** (`src/lib/security-headers.ts`):
  `next.config.ts` non è facilmente unit-testabile, una funzione pura lo è.
- **`Reporting-Endpoints`** indispensabile anche in enforce per detection di
  XSS attempt. Soglia di allarme: >50 violation/giorno o `blockedUri` riconducibile
  a un asset legittimo.
- **Un header che contiene un URL assoluto non si serializza al build.**
  `next.config.ts` → `headers()` finisce nel manifest, e `deploy.yml` builda
  **una sola immagine per tag** che serve prod _e_ sandbox: qualunque
  `NEXT_PUBLIC_*` letta lì porta il valore di produzione anche nel container
  sandbox. `Reporting-Endpoints` bakato mandava i violation report della
  sandbox all'endpoint di produzione. La regola che ne esce: se il valore di
  un header dipende dall'ambiente, il posto è `src/proxy.ts`, che gira a
  runtime e vede `APP_HOSTNAME` (`resolveAppHostname()` in
  `src/lib/hostname-env.ts` tiene la precedenza runtime > build > default in
  un posto solo). Restano nel manifest solo gli header **indipendenti
  dall'host** — e `buildSecurityHeaders` ha un test che lo asserisce.
  Corollario da tenere a mente: il matcher del proxy esclude `api/health`,
  `api/v1`, gli asset statici e `sw.js`, quindi un header spostato lì
  **sparisce** su quei path. Per la CSP non è un problema — `report-uri` è
  relativo e copre già same-origin — ma va verificato caso per caso.

---

## Double-gate rate limit prima di call esterne costose

Endpoint pubblici che chiamano servizi esterni (Turnstile siteverify ~5s
timeout, Resend, AdE) non sono protetti a sufficienza dal solo rate limit
funzionale per-utente: prima di raggiungerlo, un attaccante può aver generato
n×timeout secondi di socket pendenti e n×call HTTP outbound.

Pattern obbligato:

1. **Pre-limit** con bucket dedicato (`captchaPre:<action>:<ip>`, più permissivo
   del limite funzionale — i numeri qui sono **esempi**: le soglie vere
   stanno accanto a ogni `RateLimiter`) PRIMA
   della call esterna
2. **Limite funzionale post-call** invariato per brute-force applicativo
3. **Log strutturati separati** (`errorClass: "captcha_prelimit"` vs
   `"action_rate_limit"`)
4. **Bucket keys namespaced** (`captchaPre:<action>:<ip>` vs `<action>:<ip>`)
5. **Test invariant cardinale**: con pre-limit failure, `fetch`/external call
   NON deve essere invocata (`expect(mockFetch).not.toHaveBeenCalled()`).

Applicato a `signUp`/`signIn`/`resetPassword`. Stesso pattern per qualsiasi
endpoint che inneschi invio email, call AdE, generazione PDF, ecc.

---

## Stato condiviso tra cassa e API: `processSingleton`

Turbopack compila lo stesso file nel layer delle action e in quello delle
route: una costante di modulo diventa due istanze nello stesso processo (due
contatori, tetto doppio). Limiter e cache condivisi passano da
`processSingleton` (`src/lib/process-singleton.ts`). Gli oggetti che
attraversano un singleton sono costruiti con le classi dell'altro layer:
riconoscili per marchio (`Symbol.hasInstance`, come `src/lib/ade/errors.ts`)
o per un campo, mai per identità di classe né per `constructor.name`, che in
produzione è minificato.

## `key_version` è per RIGA: chi riscrive un campo cifrato riscrive tutta la riga

`ade_credentials.key_version` è **una colonna per riga**, non per campo: dice
con quale versione di `ENCRYPTION_KEY` sono cifrati **tutti** gli `encrypted_*`
di quella riga. Da qui tre regole:

1. **Mai cifrare con `getEncryptionKey()` etichettando con la versione letta
   dalla riga.** `encrypt(value, getEncryptionKey(), row.keyVersion)` sembra
   innocuo perché oggi coincidono, ma a cavallo di una rotazione
   (`ENCRYPTION_KEY_VERSION=2`, righe ancora a v1) produce un payload
   **marcato v1 e cifrato con la chiave v2**. Una key-map multi-versione
   corretta lo decifra con la chiave v1 → authTag mismatch → dato perso. Usa
   sempre `getEncryptionKey()` **insieme a** `getKeyVersion()`.
2. **Aggiornare un solo campo cifrato non basta.** Se scrivi un campo con la
   chiave corrente devi ri-cifrare **tutti** gli altri campi cifrati della riga
   e aggiornare `key_version` nella stessa UPDATE — altrimenti i campi non
   toccati restano cifrati con la chiave vecchia sotto un'etichetta nuova.
   Include i campi opzionali (`encrypted_pin`, `encrypted_username`): decifra e
   ri-cifra solo se non-null, mai `decrypt(null)`.

3. **Lato lettura, la key map viene da `getEncryptionKeys()`** (`src/lib/crypto.ts`),
   mai da `new Map([[row.keyVersion, getEncryptionKey()]])`: quest'ultima mappa
   la versione **memorizzata** sulla chiave **corrente**, cioè mente esattamente
   nella finestra di rotazione in cui la key map serve. Simmetria da tenere a
   mente: si **decifra** da N versioni (`getEncryptionKeys()`), si **cifra** su
   una sola (`getEncryptionKey()` + `getKeyVersion()`).

Riferimento: `reencryptCredentialFields` in `src/server/onboarding-actions.ts`;
runbook di rotazione nella skill `ade-integration`.

**Test:** con `ENCRYPTION_KEY_VERSION` diverso dalla `keyVersion` della riga,
asserire che OGNI chiamata a `encrypt` usa la versione corrente e che il set
dell'UPDATE contiene `keyVersion` aggiornata.

---

## UPDATE dopo I/O esterno lungo: optimistic lock, non `WHERE id` secco

Una server action che legge una riga, chiama un provider esterno per secondi
(login/cambio password AdE, Stripe) e **poi** scrive, ha una finestra in cui
un'altra sessione dello stesso utente può aver sostituito quella riga. Il
`WHERE businessId` secco sovrascrive il lavoro dell'altra sessione con dati
derivati da uno snapshot stantio.

Pattern (da `finalizeAdeVerification` / `changeAdePassword`): snapshottare
`row.updatedAt` **prima** della chiamata esterna e guardare l'UPDATE con

```ts
sql`date_trunc('milliseconds', ${table.updatedAt}) = ${snapshot.toISOString()}::timestamptz`;
```

`date_trunc` perché PostgreSQL scrive con precisione microsecondo mentre `Date`
è millisecondo; ISO string + cast esplicito perché dentro un template `sql`
Drizzle non ha il tipo colonna per bindare un `Date` (postgres-js crasha su
`Buffer.byteLength(<Date>)`). Aggiungi al guard anche i campi discriminanti che
non devono essere cambiati (es. `loginMethod = 'fisconline'`).

Chiudere con `.returning({ id })`: 0 righe = lock miss → `logger.warn` +
`{ error }` esplicito. **Il messaggio deve riflettere che l'effetto esterno è
già avvenuto**: dopo un cambio password andato a buon fine su AdE, l'utente va
spinto alla ri-verifica delle credenziali, non a ritentare il cambio.

### Corollario: `updatedAt` è un lock, non un campo qualsiasi

Una volta che una colonna fa da versione, **ogni** scrittura sulla stessa riga
la muove — anche quelle che col lock non c'entrano niente. Il builder Drizzle
fa scattare `$onUpdate` su `updatedAt` a ogni `db.update(table).set({…})`,
quindi una riga di telemetria scritta accanto al dato vero (un contatore, un
esito, un `last_seen`) invalida il lock di una sessione concorrente: l'altra
verifica si vede rispondere "credenziali cambiate durante la verifica" e
abbandona, per una scrittura che non ha toccato nessuna credenziale.

Chi scrive colonne accessorie su una riga lockata va in SQL raw via
`db.execute(sql\`UPDATE … SET <solo le colonne accessorie>\`)`, che non passa
per `$onUpdate`. Due esempi in repo, per ragioni identiche: `touchLastSeen`
(`src/lib/server-auth.ts`) e `recordVerifyOutcome`
(`src/server/onboarding-actions.ts`).

Due conseguenze pratiche. Il timestamp lo mette **Postgres** con `now()`, non
JS: dentro un template `sql` non c'è column-type context per bindare un `Date`.
E una scrittura accessoria è **best-effort** — try/catch, `logger.warn`, mai
propagare: perdere una riga di telemetria è accettabile, far fallire
l'operazione vera che l'ha generata non lo è mai.

L'inverso vale pure: prima di aggiungere una colonna a una tabella lockata,
guarda se il codice la scriverà **fuori** dalla transazione guardata. Se sì, o
è SQL raw, o quella colonna diventa una fonte di lock miss intermittenti —
il tipo di bug che non si riproduce mai in locale perché serve concorrenza.

---

## `setInterval` in costruttori long-lived: chiamare `.unref?.()`

Classi che istanziano `setInterval` nel costruttore (`RateLimiter`, scheduler,
cache evictor) devono invocare `.unref?.()` sul timer. Senza unref il timer
mantiene il process Node alive — irrilevante per container server (event loop
ha sempre altre referenze), fragile per script one-shot, test runner, setup
jobs che si aspettano exit pulito.

Optional chaining (`?.`) per safety in edge runtime che non espongono l'API.
Test: spy su `setInterval` con `mockReturnValueOnce({ unref })` + verifica
`expect(unref).toHaveBeenCalledTimes(1)` (richiede `vi.useRealTimers()` se il
file usa `vi.useFakeTimers()`).

---

## Sentry Logs è una denylist

Il drain pino → Sentry Logs inoltra ogni campo non redatto, mentre il path
delle eccezioni (`sanitizeForTelemetry`) è un'allowlist. Ogni PII nuova
loggata, anche a `info`, va in `REDACT_PATHS` in due forme (`chiave` e
`*.chiave`). Body e IP negli eventi li decide `SENTRY_DATA_COLLECTION`
(`src/lib/sentry-filters.ts`): a ogni major di `@sentry/nextjs` rileggi i
default di `dataCollection`, perché è lì che un aggiornamento allarga la
raccolta. Gate: `src/lib/logger.test.ts`,
`tests/unit/sentry-data-collection.test.ts`.

## Autorizzazione: mai solo in un layout

Un `layout.tsx` **non è garantito girare a ogni richiesta**. Se una richiesta RSC
porta un `Next-Router-State-Tree` che dichiara il layout già renderizzato, il
server rende solo il sottoalbero che differisce (la pagina) e il `notFound()` del
layout non viene mai eseguito; l'header lo sceglie il client. La documentazione
di Next sconsiglia l'auth nel solo layout per questo motivo. Il middleware
(`proxy.ts`) non rimedia: autentica, non autorizza.

Regola per `/admin` (e per ogni area con dati cross-tenant): il controllo sta
**dove il dato viene letto**, non solo sul percorso di render che passa dal
layout. `src/server/admin-guard.ts` ha `requireAdmin()` (lancia
`AdminAccessError`, per le letture) e `requireAdminOrNotFound()` (login / 404,
per i server component); è chiamato da `layout.tsx`, da `page.tsx` e da
`runAdminRead()`, prima di acquisire il posto in coda. `getAuthenticatedUser` è
in `cache()`: il controllo ripetuto costa una sola chiamata a Supabase Auth per
render. Una nuova pagina o lettura admin eredita il gate passando da
`runAdminRead`; una nuova pagina sotto `/admin` che legge il dato in altro modo
deve chiamare `requireAdminOrNotFound()` per prima cosa. Una server action
admin (`src/server/admin-actions.ts`) è un endpoint RPC raggiungibile da
chiunque ne conosca l'id: verifica `requireAdmin()` come prima istruzione e
risponde `{ error }` al rifiuto, prima di validare qualunque input — un non-admin
non deve poter distinguere un argomento valido da uno invalido.

Origine: audit `security-audit` run-1 (candidato letto dal sorgente di Next
16.4.1: `walk-tree-with-flight-router-state` salta i layout dei segmenti già
presenti nello state tree). Non riprodotto a runtime: il fix è difesa in
profondità e vale a prescindere.

---

## Sessione AdE aperta e mai usata: chiudila

CIE e SPID (real) saltano il logout dopo il login perché, a verifica riuscita,
la sessione entra in `adeInteractiveSessionStore`. Se la verifica **non** riesce
(identità diversa, credenziali cambiate durante la verifica, salvataggio
fallito) la sessione non va in nessun posto: senza `closeUnusedAdeSession` resta
aperta sul portale fino alla sua scadenza e nessuno può più chiuderla. Vale
anche per `connectAdeWithSpid`, dove l'adozione apre la sessione prima del
controllo d'identità. Il logout è best-effort: un errore si logga e non cambia
l'esito. Alla cancellazione dell'utente `purgeUserById` chiude le due cache del
suo business per lo stesso motivo.
