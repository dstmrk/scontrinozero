import type { ErrorEvent, EventHint } from "@sentry/nextjs";

function extractErrorMessage(event: ErrorEvent, hint?: EventHint): string {
  const original = hint?.originalException;
  if (original instanceof Error) {
    return original.message;
  }
  if (typeof original === "string") {
    return original;
  }
  return event.exception?.values?.[0]?.value ?? "";
}

/**
 * Messaggi nativi del browser per fallimenti di rete a livello di trasporto
 * (TCP/TLS drop, nessuna connessione, app iOS in background).
 * Non vengono mai generati da codice applicativo — sono sempre non azionabili.
 */
const NETWORK_FAILURE_MESSAGES = ["Load failed", "Failed to fetch"];

/**
 * True se l'evento è un fallimento di rete client-side — il browser non è
 * riuscito a completare la chiamata fetch() prima di ricevere una risposta.
 * Tipico su mobile con connessione instabile (issue SCONTRINOZERO-J).
 *
 * La fetch-instrumentation di Sentry (`@sentry/core/instrument/fetch.ts`)
 * arricchisce il messaggio col suffisso `(<host>)` — es.
 * `"Failed to fetch (safesearchinc.com)"` da uno script iniettato da
 * un'estensione browser (issue SCONTRINOZERO-R), o `(app.scontrinozero.it)`
 * su un `fetchServerAction` caduto. Matchiamo quindi sia la forma nuda sia
 * quella col suffisso, restando stretti (`base` seguita da ` (`) per non
 * catturare messaggi applicativi che iniziano per caso con la stessa base.
 */
export function isClientNetworkFailure(
  event: ErrorEvent,
  hint?: EventHint,
): boolean {
  const message = extractErrorMessage(event, hint);
  return NETWORK_FAILURE_MESSAGES.some(
    (base) => message === base || message.startsWith(`${base} (`),
  );
}

/**
 * Frasi dei `DOMException: NetworkError` prodotti dal GATT di Web Bluetooth
 * quando la stampante termica non risponde (spenta, batteria esaurita, fuori
 * portata): "GATT operation failed for unknown reason.", "GATT Server is
 * disconnected…", "Bluetooth Device is no longer in range.".
 */
const BLUETOOTH_GATT_PHRASES = ["GATT", "Bluetooth Device"];

/**
 * True se l'evento è una scrittura GATT fallita verso la stampante Bluetooth.
 *
 * Perché filtrarla: è una **condizione ordinaria d'uso** — la stampantina al
 * banco viene spenta, si scarica o esce dal raggio — che l'utente vede già
 * come "Stampante non raggiungibile…" e risolve con "Ricollega" (regola 20:
 * errori prevedibili dall'input → nessuna issue Sentry).
 *
 * Perché arriva comunque come `unhandledrejection`: la coda interna di
 * `@point-of-sale/webbluetooth-receipt-printer@2` fa `await job()` senza
 * catch, quindi il rigetto della `writeValueWithResponse` non passa mai dal
 * nostro `try/catch` — `printBytes` lo intercetta solo col timeout
 * (`PRINT_TIMEOUT_MS` in `src/lib/printing/bluetooth-printer.ts`), mentre il
 * rigetto originale finisce a `window.onunhandledrejection`.
 *
 * Lo scope è stretto — tipo `NetworkError` **e** frase GATT — così un
 * `NetworkError` di altra origine resta visibile.
 */
export function isBluetoothGattFailure(
  event: ErrorEvent,
  hint?: EventHint,
): boolean {
  const original = hint?.originalException;
  const type =
    original instanceof DOMException
      ? original.name
      : event.exception?.values?.[0]?.type;
  if (type !== "NetworkError") return false;

  const message = extractErrorMessage(event, hint);
  return BLUETOOTH_GATT_PHRASES.some((phrase) => message.includes(phrase));
}

/**
 * Funzioni del runtime di streaming SSR iniettato da React (Fizz): `$RS`
 * (completeSegment), `$RC` (completeBoundary) e simili spostano i nodi DOM dei
 * boundary Suspense man mano che lo stream arriva dal server. Sono codice
 * generato da React, non frame applicativi.
 */
const REACT_STREAM_RUNTIME_FUNCTIONS = new Set([
  "$RS",
  "$RC",
  "$RM",
  "$RR",
  "$RB",
  "$RT",
  "$RX",
]);

/**
 * True se l'evento è la benigna race del runtime di streaming SSR di React:
 * `TypeError: null is not an object (evaluating 'b.parentNode')` (frase Safari;
 * su Chrome `Cannot read properties of null (reading 'parentNode')`) lanciato da
 * `$RS`/`$RC`. Accade su Mobile Safari quando il nodo placeholder di un boundary
 * Suspense è già stato rimosso dal DOM (navigazione rapida, bfcache, estensione)
 * prima che lo stream lo risolva: `b.parentNode` è `null`. È codice generato da
 * React — non nostro e non azionabile (issue SCONTRINOZERO-K). Lo scope è stretto
 * (messaggio su `parentNode` null + frame del runtime Fizz nello stack) per non
 * filtrare un eventuale bug applicativo reale che tocchi `parentNode`.
 */
export function isReactStreamingDomError(
  event: ErrorEvent,
  hint?: EventHint,
): boolean {
  const message = extractErrorMessage(event, hint);
  if (!message.includes("parentNode") || !message.includes("null")) {
    return false;
  }

  const frames = event.exception?.values?.flatMap(
    (value) => value.stacktrace?.frames ?? [],
  );
  return Boolean(
    frames?.some(
      (frame) =>
        frame.function != null &&
        REACT_STREAM_RUNTIME_FUNCTIONS.has(frame.function),
    ),
  );
}

/**
 * Script iniettato dal browser in-app di Facebook/Instagram (Android WebView)
 * per il proprio navigation performance logging. Tenta di richiamare il
 * bridge nativo Java dopo che l'Activity ospite è già stata distrutta
 * (l'utente ha chiuso l'in-app browser o è navigato altrove): "Java object is
 * gone" segnala che l'oggetto JS-to-Java non esiste più lato nativo. Non è
 * codice nostro — lo stack è interamente `app://navigation_performance_logger_android`,
 * un file che l'app non serve mai — e non è azionabile (issue
 * SCONTRINOZERO-10).
 */
const IN_APP_BROWSER_BRIDGE_SCRIPT = "navigation_performance_logger_android";

/**
 * True se l'evento è il fallimento benigno del bridge nativo dell'in-app
 * browser Facebook/Instagram. Lo scope combina messaggio ("Java object is
 * gone") e frame dello stack (`navigation_performance_logger_android`) per
 * non filtrare un eventuale errore applicativo che citi per caso lo stesso
 * messaggio.
 */
export function isInAppBrowserBridgeError(
  event: ErrorEvent,
  hint?: EventHint,
): boolean {
  const message = extractErrorMessage(event, hint);
  if (!message.includes("Java object is gone")) {
    return false;
  }

  const frames = event.exception?.values?.flatMap(
    (value) => value.stacktrace?.frames ?? [],
  );
  return Boolean(
    frames?.some((frame) =>
      frame.filename?.includes(IN_APP_BROWSER_BRIDGE_SCRIPT),
    ),
  );
}

/**
 * Filename che V8 assegna ai frame di codice valutato da stringa (`eval`,
 * `new Function`, script iniettati via `executeScript` dalle estensioni).
 */
const ANONYMOUS_SCRIPT_FILENAME = "<anonymous>";

/**
 * True se l'evento è un `eval` di codice **non nostro** che la CSP ha bloccato:
 * `EvalError` su `'unsafe-eval'` con uno stack fatto solo di frame
 * `<anonymous>`. In pratica è il content script di un'estensione che inietta
 * una stringa nel mondo della pagina (`injFunc` → `eval`): la CSP fa il suo
 * lavoro, la pagina funziona, e l'evento non è azionabile (issue
 * SCONTRINOZERO-14).
 *
 * Il nostro codice non usa `eval` (`'unsafe-eval'` è escluso di proposito,
 * `src/lib/security-headers.ts`). Se lo facesse una nostra dipendenza, almeno
 * un frame punterebbe a `/_next/static/` e l'evento passerebbe: quel caso va
 * visto, perché vorrebbe dire che la CSP sta rompendo l'app. Per lo stesso
 * motivo non filtriamo un evento senza stack né con frame privi di filename:
 * l'origine estranea va dimostrata, non presunta.
 */
export function isInjectedEvalCspViolation(
  event: ErrorEvent,
  hint?: EventHint,
): boolean {
  const original = hint?.originalException;
  const type =
    original instanceof Error
      ? original.name
      : event.exception?.values?.[0]?.type;
  if (type !== "EvalError") return false;

  const message = extractErrorMessage(event, hint);
  if (!message.includes("'unsafe-eval'")) return false;

  const frames =
    event.exception?.values?.flatMap(
      (value) => value.stacktrace?.frames ?? [],
    ) ?? [];
  return (
    frames.length > 0 &&
    frames.every((frame) => frame.filename === ANONYMOUS_SCRIPT_FILENAME)
  );
}

/**
 * Namespace globale che Brave per iOS — un fork di Firefox per iOS — si
 * aspetta di trovare nella pagina: i suoi user script (reader mode e simili)
 * vengono iniettati nel documento via WKWebView e leggono
 * `window.__firefox__`. Quando l'oggetto manca, lo script lancia un
 * `ReferenceError`/`TypeError` che finisce nel nostro `onerror` globale.
 * Il nostro codice non usa mai questo nome.
 */
const BRAVE_IOS_INJECTED_NAMESPACE = "__firefox__";

/**
 * True se l'evento è il fallimento di uno user script iniettato da Brave su
 * iOS (issue SCONTRINOZERO-15, SCONTRINOZERO-16). Stack con un solo frame
 * `global code` alla riga 1 della pagina, cioè codice valutato nel documento,
 * non caricato da `/_next/static/`: l'utente non si accorge di nulla, e non
 * possiamo intervenire.
 *
 * Il messaggio basta a riconoscerlo, perché `__firefox__` può venire solo dal
 * browser. Come per `isInjectedEvalCspViolation`, però, l'evento passa se un
 * frame punta al nostro bundle: vorrebbe dire che il nome l'ha scritto
 * qualcosa che spediamo noi.
 */
export function isBraveIosInjectedScriptError(
  event: ErrorEvent,
  hint?: EventHint,
): boolean {
  const message = extractErrorMessage(event, hint);
  if (!message.includes(BRAVE_IOS_INJECTED_NAMESPACE)) return false;

  const frames =
    event.exception?.values?.flatMap(
      (value) => value.stacktrace?.frames ?? [],
    ) ?? [];
  return !frames.some((frame) => frame.filename?.includes("/_next/static/"));
}

/**
 * Rigetto di `runtime.sendMessage()` in Safari quando la tab del destinatario
 * non esiste più. È un'API delle estensioni: il nostro codice non la usa.
 */
const EXTENSION_TAB_NOT_FOUND_MESSAGE =
  "Invalid call to runtime.sendMessage(). Tab not found.";

/**
 * True se l'evento è la promise rigettata di un'estensione Safari che scrive a
 * una tab chiusa (issue SCONTRINOZERO-1G). Arriva senza stack, quindi decide
 * il messaggio, confrontato per intero. Come per
 * `isBraveIosInjectedScriptError`, un frame del nostro bundle fa passare
 * l'evento.
 */
export function isExtensionTabNotFoundError(
  event: ErrorEvent,
  hint?: EventHint,
): boolean {
  if (extractErrorMessage(event, hint) !== EXTENSION_TAB_NOT_FOUND_MESSAGE) {
    return false;
  }

  const frames =
    event.exception?.values?.flatMap(
      (value) => value.stacktrace?.frames ?? [],
    ) ?? [];
  return !frames.some((frame) => frame.filename?.includes("/_next/static/"));
}

/**
 * Dominio pubblico di ScontrinoZero.
 *
 * **Hardcoded di proposito**: non può derivare da `APP_HOSTNAME` o dalle
 * `NEXT_PUBLIC_*_HOSTNAME` come fanno `parseTrustedHostnameEnv()` e
 * `getAppHostname()`, perché un'istanza self-hosted quelle env le imposta col
 * **proprio** dominio — ed è esattamente l'istanza da cui non vogliamo eventi.
 * Derivarla dall'ambiente renderebbe il filtro un no-op proprio dove serve.
 */
const OWN_APEX_DOMAIN = "scontrinozero.it";

/**
 * Host di sviluppo locale: chi lavora con un DSN in `.env.local` deve
 * continuare a vedere i propri eventi. In CI e su `:dev` Sentry è comunque
 * spento (`deploy-dev.yml` non passa il DSN), quindi qui non passa nulla.
 */
const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isOwnHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (LOCAL_HOSTNAMES.has(host)) return true;
  // Confronto per label, non per suffisso nudo: `notscontrinozero.it` e
  // `scontrinozero.it.evil.example` NON sono nostri.
  return host === OWN_APEX_DOMAIN || host.endsWith(`.${OWN_APEX_DOMAIN}`);
}

/**
 * True se l'evento arriva da un host che non è nostro — in pratica da
 * un'**istanza self-hosted** di ScontrinoZero.
 *
 * Perché serve: `deploy.yml` passa `NEXT_PUBLIC_SENTRY_DSN` come build-arg, e
 * Next.js inlinea i `NEXT_PUBLIC_*` come **letterali nel bundle** al build.
 * L'immagine è pubblica su GHCR (self-hosting è un piano supportato, €0),
 * quindi chiunque esegua `ghcr.io/dstmrk/scontrinozero:latest` ha il DSN dentro
 * il JS e Sentry **attivo e puntato su questo progetto** senza saperlo: i suoi
 * errori diventano nostre issue.
 *
 * Lo split `SENTRY_DSN` (runtime, server) vs `NEXT_PUBLIC_SENTRY_DSN`
 * (build, browser) toglie il DSN dal bundle server, ma per il **browser**
 * l'inlining è inevitabile finché l'immagine è una sola: da lì il filtro resta
 * l'unica difesa. Rotazione del DSN e distinguo fra i due progetti Sentry →
 * skill `deploy-release`.
 *
 * Due danni, uno peggiore dell'altro:
 * 1. Telemetria inquinata. SCONTRINOZERO-11 — un allarme `CF-Connecting-IP`
 *    mancante, taggato `environment: production` — veniva da una macchina di
 *    terzi (boot time, core e RAM diversi dal nostro VPS) e ci è costato un'ora
 *    di indagine su un attacco che non esisteva.
 * 2. Dati personali altrui. La regola 22 lega l'utente allo scope con
 *    `Sentry.setUser({ id })`: un'istanza self-hosted ci manda gli ID dei
 *    **suoi** utenti, di cui il titolare è un altro.
 *
 * ⚠️ Fail-open deliberato: un evento **senza** host determinabile passa. Gli
 * errori fuori da una request — cron, migrazioni, fallimenti al boot — non
 * hanno `request.url`, e sono proprio quelli che non possiamo permetterci di
 * perdere dalla nostra produzione. Il filtro scarta solo ciò che riconosce
 * positivamente come estraneo; il grosso della perdita è comunque
 * request-scoped.
 */
export function isForeignHostEvent(event: ErrorEvent): boolean {
  const url = event.request?.url;
  if (!url) return false;

  let hostname: string;
  try {
    hostname = new URL(url).hostname;
  } catch {
    // URL relativo o malformato: non sappiamo dire, quindi non scartiamo.
    return false;
  }
  if (!hostname) return false;

  return !isOwnHostname(hostname);
}

/**
 * `beforeSend` del client Sentry: scarta le classi di rumore browser
 * riconosciute, lascia passare tutto il resto.
 *
 * Vive qui e non inline in `instrumentation-client.ts` perché lint SonarJS
 * e coverage per file valgono su `src/`: la logica dei filtri resta coperta
 * dai test e analizzata, mentre il file di bootstrap in root resta pura
 * configurazione.
 *
 * ⚠️ Il bootstrap client è **solo** `instrumentation-client.ts`: il legacy
 * `sentry.client.config.ts` viene iniettato unicamente dal path webpack del
 * SDK (`@sentry/nextjs/build/cjs/config/webpack.js`) e con Turbopack — il
 * bundler di default di Next 16, quello con cui buildiamo — non viene mai
 * incluso nel bundle. Ci è costato il rumore di SCONTRINOZERO-V: i filtri
 * erano scritti e testati ma non giravano in produzione.
 */
export function clientBeforeSend(
  event: ErrorEvent,
  hint?: EventHint,
): ErrorEvent | null {
  // Istanza self-hosted che riporta nel nostro progetto (issue SCONTRINOZERO-11)
  if (isForeignHostEvent(event)) {
    return null;
  }
  // Rumore di rete transiente su mobile e fetch di estensioni browser
  // (issue SCONTRINOZERO-J, SCONTRINOZERO-R, SCONTRINOZERO-V)
  if (isClientNetworkFailure(event, hint)) {
    return null;
  }
  // Race benigna del runtime di streaming SSR di React su Mobile Safari
  // (issue SCONTRINOZERO-K)
  if (isReactStreamingDomError(event, hint)) {
    return null;
  }
  // Stampante termica spenta o fuori portata: condizione ordinaria al banco,
  // già mostrata all'utente come "Stampante non raggiungibile…" (regola 20)
  if (isBluetoothGattFailure(event, hint)) {
    return null;
  }
  // Bridge nativo dell'in-app browser Facebook/Instagram morto dopo la
  // chiusura dell'Activity ospite (issue SCONTRINOZERO-10)
  if (isInAppBrowserBridgeError(event, hint)) {
    return null;
  }
  // `eval` iniettato da un'estensione e bloccato dalla CSP: stack solo
  // `<anonymous>` (issue SCONTRINOZERO-14)
  if (isInjectedEvalCspViolation(event, hint)) {
    return null;
  }
  // User script di Brave su iOS che cerca `window.__firefox__`
  // (issue SCONTRINOZERO-15, SCONTRINOZERO-16)
  if (isBraveIosInjectedScriptError(event, hint)) {
    return null;
  }
  // Estensione Safari che scrive a una tab chiusa (issue SCONTRINOZERO-1G)
  if (isExtensionTabNotFoundError(event, hint)) {
    return null;
  }
  return event;
}

/**
 * Span root che Next.js emette per il caricamento dei moduli client component
 * lato server, da passare a `ignoreSpans` in `sentry.server.config.ts`.
 * `NextNodeServer` è la classe del server Node di Next
 * (`next/dist/server/next-server`).
 *
 * **Perché lo scartiamo: la durata non misura la richiesta a cui è
 * agganciato.** Su 7 giorni di produzione: 730 occorrenze, p95 723 s, massimo
 * 33 minuti, 65 ore di durata sommata — il 99,8% della durata totale del
 * progetto, contro gli 8,4 minuti del secondo classificato (`middleware GET`).
 * Nell'export Explore del 19 settembre è uno span **root**, e nella stessa
 * trace la transaction vera è un `GET /login` da 25 ms mentre questo dichiara
 * 502 s. Il meccanismo esatto non è noto — gli start impliciti sono sparsi,
 * quindi non è "dal boot del server" — ma lo scarto con la richiesta ospite
 * basta a qualificarlo come artefatto dell'instrumentation, non come latenza
 * vista da un utente.
 *
 * **Cosa costa non filtrarlo:** il grafico "p95 for Top Spans" della digest
 * settimanale e la classifica per durata totale diventano il grafico di questo
 * artefatto, e una regressione vera su una route reale — che vive due ordini
 * di grandezza più in basso — resta invisibile.
 *
 * **RegExp ancorata e non stringa:** in `ignoreSpans` una stringa matcha per
 * sottostringa, e noi scartiamo solo ciò che riconosciamo positivamente
 * (stessa disciplina di `isOwnHostname`). È la forma che `@sentry/nextjs`
 * stesso usa per la root span gemella `NextServer.getRequestHandler`.
 *
 * Prima di `@sentry/nextjs` 11 il filtro stava in `beforeSendTransaction`, che
 * con il default `traceLifecycle: 'stream'` non viene più invocato.
 */
export const NEXT_CLIENT_COMPONENT_LOADING_SPAN =
  /^NextNodeServer\.clientComponentLoading$/;

/**
 * Errori che Next.js lancia quando un POST colpisce la route not-found. Li
 * generano solo bot e scanner che sondano path inesistenti: nessun flusso
 * dell'app fa POST a una route che non esiste, la richiesta finisce comunque
 * in 404 e l'errore non è azionabile. Uno per issue Sentry:
 *
 * - SCONTRINOZERO-E: body non-FormData sull'handler delle Server Action
 *   (`POST /RSC/<random>.txt`).
 * - SCONTRINOZERO-T: nessuna Server Action registrata per l'ID del POST
 *   (scanner Joomla su `/index.php?option=com_sppagebuilder&...`).
 * - SCONTRINOZERO-17: Next si aspetta un payload RSC e trova `text/plain`
 *   (`POST /api` da UA `com/bot`). L'invariant si dichiara "bug in Next.js":
 *   non è codice nostro.
 *
 * Si confronta il messaggio intero, non un prefisso come `Invariant:`: un
 * invariant diverso sulla stessa route può essere un bug vero.
 */
const NOT_FOUND_PROBE_MESSAGES = [
  "Failed to parse body as FormData",
  "Failed to find Server Action",
  "Invariant: Expected RSC response, got text/plain",
];

/**
 * True se l'evento è una sonda bot sulla route not-found (vedi
 * `NOT_FOUND_PROBE_MESSAGES`). Lo scope è volutamente limitato alla
 * transaction `/_not-found`: sulle route reali gli stessi messaggi possono
 * segnalare un bug o un deploy skew genuino (client vecchio verso build
 * nuova, skill `sentry-hygiene`) e vanno lasciati passare.
 */
export function isBenignNotFoundProbeError(
  event: ErrorEvent,
  hint?: EventHint,
): boolean {
  const message = extractErrorMessage(event, hint);
  if (!NOT_FOUND_PROBE_MESSAGES.some((probe) => message.includes(probe))) {
    return false;
  }

  const transaction = event.transaction ?? "";
  return transaction.includes("/_not-found");
}

/**
 * Errore con cui Next.js respinge una Server Action quando `Origin` e host
 * non coincidono (controllo anti-CSRF) o quando il body è malformato.
 */
const SERVER_ACTION_ORIGIN_MISMATCH_MESSAGE = "Invalid Server Actions request.";

/**
 * True se l'evento è una sonda bot che simula una Server Action sulla home con
 * un `Origin` estraneo (issue SCONTRINOZERO-1D: `Origin: scontrinozero.com`,
 * dominio che fa solo redirect al `.it`). Next la respinge prima di eseguirla.
 *
 * La home non ha form né Server Action, quindi nessun utente può generare quel
 * POST. Transaction confrontata per intero: su `/login` o `/onboarding` lo
 * stesso errore vuol dire proxy o host configurati male, cioè form che non
 * partono, e deve arrivare. Se la home avrà una Server Action, il filtro va
 * tolto.
 */
export function isHomeServerActionProbeError(
  event: ErrorEvent,
  hint?: EventHint,
): boolean {
  return (
    event.transaction === "POST /" &&
    extractErrorMessage(event, hint) === SERVER_ACTION_ORIGIN_MISMATCH_MESSAGE
  );
}

/**
 * `dataCollection` comune ai due `Sentry.init` (server, browser). Da
 * @sentry/nextjs 11 `sendDefaultPii` non esiste più e i default di
 * `dataCollection` raccolgono tutto. Qui si spegne ciò che non deve uscire
 * verso un terzo:
 *
 * - **Body HTTP** (`httpBodies: []`). L'SDK lo allega fino a 10 KB, **senza**
 *   il filtro per chiavi sensibili che applica a header e cookie. Per una
 *   server action il body sono gli argomenti in chiaro: password e PIN
 *   Fisconline di `saveAdeCredentials`, l'header Cookie della sessione SPID di
 *   `connectAdeWithSpid`, che funziona da qualunque IP (docs/mobile-v2.md
 *   punto 5).
 * - **IP del client** (`userInfo: false`). Stessa regola dei log, dove `ip`
 *   è in REDACT_PATHS. Niente `user.ip_address`, e l'SDK toglie da sé i
 *   dodici header che lo portano (`x-forwarded-for`, `cf-connecting-ip`…).
 *   Nel browser Sentry smette anche di ricavarlo dalla richiesta d'invio.
 *   `Sentry.setUser({ id })` (regola 22) non ne risente.
 *
 * Verificato con l'SDK vero in `tests/unit/sentry-data-collection.test.ts`.
 * Nel browser oggi nessuna integrazione legge `httpBodies`: la
 * stessa impostazione sta anche lì perché un aggiornamento dell'SDK non riapra
 * la raccolta in silenzio, come è successo col passaggio alla 11.
 */
export const SENTRY_DATA_COLLECTION = { httpBodies: [], userInfo: false };
