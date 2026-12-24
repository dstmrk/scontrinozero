import type { AdeUtenzaCandidate, InteractiveMethod } from "./types";

/**
 * Custom error classes for the RealAdeClient.
 *
 * Typed errors allow callers to distinguish failure modes programmatically
 * (e.g., auth failure vs network error vs portal error).
 */

/**
 * Marchio d'identità degli errori AdE, unico per processo (`Symbol.for`). Il
 * valore è il codice statico della classe che ha costruito l'errore:
 * `undefined` per un `AdeError` grezzo.
 */
const ADE_ERROR_CLASS = Symbol.for("scontrinozero.ade-error-class");

/**
 * Base class for all AdE-related errors.
 *
 * **`instanceof` regge le copie duplicate del modulo.** Turbopack compila le
 * server action nel layer `action-browser` e le route nel layer `rsc`: questo
 * file diventa due moduli, quindi due copie di ogni classe nello stesso
 * processo (`src/lib/process-singleton.ts`). La cache di sessione AdE è
 * condivisa fra i layer, quindi un errore costruito dalle classi di un layer
 * arriva agli `instanceof` dell'altro. Con l'`instanceof` nativo, in
 * produzione (10/11/2026) un `AdeAuthError` sulla Developer API è stato
 * classificato `ade_failure`: "Riprova più tardi" al client invece del
 * messaggio sulle credenziali, e issue Sentry (SCONTRINOZERO-M). Lo stesso
 * difetto avrebbe marcato ERROR un transient che deve restare PENDING.
 *
 * `Symbol.hasInstance` aggiunge al controllo nativo il confronto sul marchio:
 * per una sottoclasse vale se il marchio è il suo `code` statico, per la base
 * basta il marchio. L'identità è la classe che ha costruito l'errore, non il
 * campo `code` dell'istanza: un `AdeError` grezzo con codice
 * `ADE_AUTH_FAILED` non diventa un `AdeAuthError`.
 *
 * Ogni sottoclasse **deve** dichiarare `static override readonly code`: senza,
 * erediterebbe `undefined` e fra copie accetterebbe qualunque errore AdE. Il
 * gate è in `errors.test.ts` ("identità delle classi d'errore"). Una
 * sottoclasse di una sottoclasse richiederebbe di rivedere il confronto: oggi
 * la gerarchia è piatta.
 */
export class AdeError extends Error {
  /** Codice della classe; `undefined` sulla base, che li accetta tutti. */
  static readonly code: string | undefined = undefined;

  readonly code: string;

  static [Symbol.hasInstance](value: unknown): boolean {
    if (Function.prototype[Symbol.hasInstance].call(this, value)) return true;
    if (typeof value !== "object" || value === null) return false;
    if (!Object.hasOwn(value, ADE_ERROR_CLASS)) return false;
    return (
      this.code === undefined ||
      (value as Record<symbol, unknown>)[ADE_ERROR_CLASS] === this.code
    );
  }

  constructor(code: string, message: string) {
    super(message);
    this.name = "AdeError";
    this.code = code;
    // Non enumerabile: resta fuori da serializer pino, Sentry e JSON.
    Object.defineProperty(this, ADE_ERROR_CLASS, {
      value: (new.target as typeof AdeError).code,
    });
  }
}

/** Authentication failed (wrong credentials or account locked). */
export class AdeAuthError extends AdeError {
  static override readonly code = "ADE_AUTH_FAILED";

  constructor(message: string = "Authentication failed") {
    super(AdeAuthError.code, message);
    this.name = "AdeAuthError";
  }
}

/**
 * Fisconline password expired — user must change it via the AdE portal.
 *
 * HAR finding (login_password_scaduta.har): POST /api/login/telematico
 * returns 401 with {"details":"PASSWORD_EXPIRED"} when the password has expired.
 * This is distinct from wrong credentials ({"details":"INVALID_CREDENTIALS"}).
 */
export class AdePasswordExpiredError extends AdeError {
  static override readonly code = "ADE_PASSWORD_EXPIRED";

  constructor() {
    super(AdePasswordExpiredError.code, "Password Fisconline scaduta");
    this.name = "AdePasswordExpiredError";
  }
}

/**
 * Utenza Fisconline **bloccata** dall'Agenzia delle Entrate.
 *
 * HAR/produzione (17/09/2026): `POST /api/login/telematico` risponde `401` con
 * `{"details":"ACCOUNT_LOCKED"}`. Distinto da credenziali sbagliate
 * (`INVALID_CREDENTIALS`) e da password scaduta (`PASSWORD_EXPIRED`).
 *
 * Perché una classe dedicata e non un `AdeAuthError`: il rimedio è opposto.
 * Con credenziali sbagliate si ricontrollano CF, password e PIN; con l'utenza
 * bloccata quei campi sono **giusti** e riscriverli non sblocca niente — anzi,
 * ogni tentativo in più può prolungare il blocco. Il primo esercente che ci è
 * finito dentro ha letto "Credenziali Fisconline non valide. Verifica codice
 * fiscale, password e PIN", le ha riscritte tre volte e ha scritto
 * all'assistenza dicendo che i dati erano corretti. Lo erano.
 *
 * Stessa famiglia di `AdeNoPartitaIvaError` (SCONTRINOZERO-13): incolpare le
 * credenziali per qualcosa che non sono le credenziali.
 */
export class AdeAccountLockedError extends AdeError {
  static override readonly code = "ADE_ACCOUNT_LOCKED";

  constructor() {
    super(AdeAccountLockedError.code, "Utenza Fisconline bloccata");
    this.name = "AdeAccountLockedError";
  }
}

/** Session expired, re-auth was attempted and also failed. */
export class AdeSessionExpiredError extends AdeError {
  static override readonly code = "ADE_SESSION_EXPIRED";

  constructor() {
    super(AdeSessionExpiredError.code, "Session expired and re-auth failed");
    this.name = "AdeSessionExpiredError";
  }
}

/** The AdE portal returned a non-200 status or unexpected response. */
export class AdePortalError extends AdeError {
  static override readonly code = "ADE_PORTAL_ERROR";

  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(AdePortalError.code, message);
    this.name = "AdePortalError";
    this.statusCode = statusCode;
  }
}

/**
 * Login accettato dallo IAM, ma `initLight` risponde non-2xx e senza il token
 * `x-appl`: il portale non sta aprendo sessioni. SCONTRINOZERO-1F e -M
 * (24/12/2026): 400 a body vuoto alternati a 500 di `wizardTemplate`, con
 * credenziali valide, rientrati da soli in sei minuti.
 *
 * Classe dedicata perché `isTransientAdeError` la riconosca senza rendere
 * transient ogni 4xx: sugli altri endpoint un 400 può essere un payload nostro
 * sbagliato. Un 2xx senza `x-appl` resta `AdePortalError`: lì può essere
 * cambiato il flusso dell'AdE, e deve aprire un'issue.
 */
export class AdeHandshakeError extends AdeError {
  static override readonly code = "ADE_HANDSHAKE_FAILED";

  readonly statusCode: number;

  constructor(statusCode: number) {
    super(
      AdeHandshakeError.code,
      `initLight returned status ${statusCode} without the x-appl token`,
    );
    this.name = "AdeHandshakeError";
    this.statusCode = statusCode;
  }
}

/**
 * L'invio del documento ha ricevuto un HTTP di successo (200) ma il body non è
 * JSON valido — pagina di manutenzione HTML servita con 200, risposta troncata,
 * proxy interposto. La POST è stata **consegnata**: il documento fiscale può
 * essere stato registrato su AdE o no → l'esito è **ignoto**, non una failure
 * definitiva.
 *
 * Perché una classe dedicata e non un `AdePortalError`: marcare la riga ERROR
 * la farebbe uscire dall'indice unique parziale su `voided_document_id` e dalla
 * riconciliazione pre-resubmit, aprendo la porta a un doppio annullo / doppia
 * emissione (documento fiscale duplicato, irreversibile). Per questo
 * `isTransientAdeError` la riconosce: significato del predicato = "esito non
 * determinabile → non marcare ERROR, lascia PENDING". La stale recovery
 * riconcilia contro AdE via `searchDocuments` prima di qualunque re-submit.
 *
 * Mai includere il body nel messaggio: contiene dati fiscali (importi, CF).
 */
export class AdeUnknownOutcomeError extends AdeError {
  static override readonly code = "ADE_UNKNOWN_OUTCOME";

  readonly statusCode: number;
  readonly contentType: string | null;

  constructor(statusCode: number, contentType: string | null) {
    super(
      AdeUnknownOutcomeError.code,
      `Document submission returned status ${statusCode} with a non-JSON body (content-type: ${contentType ?? "unknown"})`,
    );
    this.name = "AdeUnknownOutcomeError";
    this.statusCode = statusCode;
    this.contentType = contentType;
  }
}

/**
 * L'utenza AdE ha fatto login correttamente ma non ha **nessuna partita IVA**
 * su cui operare: `wizardTemplate` (Fisconline/CIE) o `dati/fiscali` /
 * `gestori/me` (SPID) rispondono `200` con un body valido in cui la P.IVA non
 * c'è.
 *
 * Perché una classe dedicata e non `AdePortalError(200, ...)`: il portale non
 * è guasto, ha risposto quello che doveva. La causa sta nell'utenza —
 * `isExpectedUserAdeError` la riconosce e la manda a `warn`, fuori da Sentry
 * (regola 20). Prima era un `ade_failure`: SCONTRINOZERO-13 apriva una issue
 * per ogni tentativo mentre l'utente vedeva "Controlla le credenziali" e le
 * riscriveva — quattro volte in quaranta secondi, con credenziali già corrette.
 *
 * Payload osservato in produzione (nessuna chiave `PIva`, solo le altre
 * personae del wizard): `cfUidUltimo`, `hasDelega`, `intermediario`,
 * `richiestaIncarichi`, `soloPerMe`, `tutore`. Accade quando la P.IVA è
 * intestata a un soggetto diverso dalla persona che accede — società, studio,
 * delega a intermediario. Il ramo `incaricato` oggi è supportato e porta al
 * picker (`AdeUtenzaSelectionRequiredError`); qui arriva solo un'utenza senza
 * P.IVA dirette né incarichi leggibili, cioè i rami `delega` e `tutore` mai
 * osservati — rischio accettato in `docs/architecture/accepted-risks.md`.
 *
 * `source` è l'endpoint che ha risposto senza P.IVA, per distinguere i tre
 * percorsi nei log. Mai includere CF, P.IVA o denominazione nel messaggio.
 */
export class AdeNoPartitaIvaError extends AdeError {
  static override readonly code = "ADE_NO_PARTITA_IVA";

  readonly source: string;

  constructor(source: string) {
    super(
      AdeNoPartitaIvaError.code,
      `No Partita IVA available for this AdE account (source: ${source})`,
    );
    this.name = "AdeNoPartitaIvaError";
    this.source = source;
  }
}

/**
 * Il login è riuscito e delle partite IVA ci sono, ma quale usare non è
 * determinabile da soli: o ce n'è più d'una, o l'unica strada passa da un
 * incarico per conto di un altro soggetto (HAR.md #18).
 *
 * Perché anche con **un solo** incarico: la scelta diventa immutabile alla
 * prima verifica riuscita, quindi legare un account a una società senza che
 * nessuno l'abbia confermato è un errore che si ripara solo aprendo un altro
 * account. Il portale stesso chiede sempre.
 *
 * Distinta da `AdeNoPartitaIvaError`, che vale quando non c'è proprio niente da
 * scegliere. `candidates` trasporta la lista perché è quello che serve a chi
 * dovrà mostrarla: la classe è il punto di aggancio del picker.
 */
export class AdeUtenzaSelectionRequiredError extends AdeError {
  static override readonly code = "ADE_UTENZA_SELECTION_REQUIRED";

  readonly candidates: AdeUtenzaCandidate[];

  constructor(candidates: AdeUtenzaCandidate[]) {
    super(
      AdeUtenzaSelectionRequiredError.code,
      `AdE account can operate on ${candidates.length} VAT number(s): one must be selected`,
    );
    this.name = "AdeUtenzaSelectionRequiredError";
    this.candidates = candidates;
  }
}

/**
 * L'utenza di lavoro scelta in passato non è più fra quelle che il portale offre
 * oggi: incarico revocato, società cessata, o una P.IVA che non è mai stata di
 * questo accesso.
 *
 * È una condizione **permanente** finché qualcuno non rimette a posto le
 * abilitazioni sul portale AdE — nessun retry la risolve — e non è un guasto
 * nostro: `isExpectedUserAdeError` la manda a `warn`, fuori da Sentry.
 */
export class AdeUtenzaNotAvailableError extends AdeError {
  static override readonly code = "ADE_UTENZA_NOT_AVAILABLE";

  readonly piva: string;

  constructor(piva: string) {
    super(
      AdeUtenzaNotAvailableError.code,
      "The selected working identity is no longer offered by the AdE portal",
    );
    this.name = "AdeUtenzaNotAvailableError";
    this.piva = piva;
  }
}

/** Network-level error (DNS, timeout, connection refused). */
export class AdeNetworkError extends AdeError {
  static override readonly code = "ADE_NETWORK_ERROR";

  override readonly cause: unknown;

  constructor(cause: unknown) {
    const msg = cause instanceof Error ? cause.message : "Network error";
    super(AdeNetworkError.code, msg);
    this.name = "AdeNetworkError";
    this.cause = cause;
  }
}

/**
 * La sessione AdE per un metodo interattivo (CIE/SPID) è assente o scaduta e
 * non può essere ri-creata in autonomia dal server (il secondo fattore è
 * un'azione umana: push/OTP). L'emissione/annullo la traduce in
 * `{ reauthRequired: true }` così la UI chiede all'utente di ri-collegarsi.
 * Distinta da `AdeSessionExpiredError` (Fisconline, dove il re-login silenzioso
 * è possibile e il suo fallimento è un errore vero).
 */
export class AdeReauthRequiredError extends AdeError {
  static override readonly code = "ADE_REAUTH_REQUIRED";

  readonly method: InteractiveMethod;

  constructor(method: InteractiveMethod) {
    super(
      AdeReauthRequiredError.code,
      `Interactive re-authentication required (${method})`,
    );
    this.name = "AdeReauthRequiredError";
    this.method = method;
  }
}

/**
 * Notifica push non approvata entro la finestra di polling.
 *
 * Nato per SPID, oggi lo lancia solo il polling push di CIE (`cieMaxPolls`):
 * il flusso SPID su HTTP è stato rimosso. Nome e codice `ADE_SPID_TIMEOUT`
 * restano invariati per non toccare classificazione e log in questa slice.
 */
export class AdeSpidTimeoutError extends AdeError {
  static override readonly code = "ADE_SPID_TIMEOUT";

  constructor(maxPolls: number) {
    super(
      AdeSpidTimeoutError.code,
      `SPID push notification not approved after ${maxPolls} polls`,
    );
    this.name = "AdeSpidTimeoutError";
  }
}
