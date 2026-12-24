import { describe, expect, it, vi } from "vitest";

import {
  AdeAccountLockedError,
  AdeAuthError,
  AdeError,
  AdeNetworkError,
  AdeNoPartitaIvaError,
  AdePasswordExpiredError,
  AdeHandshakeError,
  AdePortalError,
  AdeSessionExpiredError,
  AdeSpidTimeoutError,
  AdeUnknownOutcomeError,
  AdeUtenzaNotAvailableError,
  AdeUtenzaSelectionRequiredError,
} from "./errors";
import {
  getUserFacingAdeErrorMessage,
  isExpectedUserAdeError,
  isTransientAdeError,
  notTransmittedReason,
} from "./error-messages";

const FALLBACK = "Operazione fallita. Riprova.";

describe("getUserFacingAdeErrorMessage", () => {
  it("returns the password-expired message with passwordExpired flag", () => {
    const result = getUserFacingAdeErrorMessage(
      new AdePasswordExpiredError(),
      FALLBACK,
    );
    expect(result.message).toBe("La password Fisconline è scaduta.");
    expect(result.passwordExpired).toBe(true);
  });

  it("returns the credentials message for AdeAuthError", () => {
    const result = getUserFacingAdeErrorMessage(new AdeAuthError(), FALLBACK);
    expect(result.message).toBe(
      "Credenziali Fisconline non valide. Verifica codice fiscale, password e PIN.",
    );
    expect(result.passwordExpired).toBeUndefined();
  });

  it("non incolpa le credenziali quando l'utenza non ha partite IVA", () => {
    const result = getUserFacingAdeErrorMessage(
      new AdeNoPartitaIvaError("wizardTemplate"),
      FALLBACK,
    );
    // SCONTRINOZERO-13: il messaggio storico ("Controlla le credenziali")
    // manda l'utente a riscrivere credenziali che sono già corrette.
    expect(result.message).toContain("Le credenziali sono corrette");
    expect(result.message).toContain("partita IVA");
    expect(result.message).toContain("info@scontrinozero.it");
    expect(result.message).not.toContain("Verifica codice fiscale");
    // Questo ramo scatta a ZERO candidati: dire che l'accesso per conto di
    // altri "non è supportato" è falso da quando esiste il picker.
    expect(result.message).not.toMatch(/non è supportato|non gestisce/i);
    expect(result.passwordExpired).toBeUndefined();
  });

  it("usa lo stesso messaggio no-P.IVA anche per il metodo CIE", () => {
    const result = getUserFacingAdeErrorMessage(
      new AdeNoPartitaIvaError("wizardTemplate"),
      FALLBACK,
      "cie",
    );
    expect(result.message).toContain("Le credenziali sono corrette");
  });

  it("returns the network message for AdeNetworkError", () => {
    const result = getUserFacingAdeErrorMessage(
      new AdeNetworkError(new Error("ECONNRESET")),
      FALLBACK,
    );
    expect(result.message).toBe(
      "Il portale Agenzia delle Entrate Fatture e Corrispettivi non è raggiungibile al momento. Non dipende da te né da ScontrinoZero. Riprova tra qualche minuto.",
    );
  });

  it("returns the portal-down message for AdePortalError with 5xx", () => {
    const result = getUserFacingAdeErrorMessage(
      new AdePortalError(500, "wizardTemplate failed with status 500"),
      FALLBACK,
    );
    expect(result.message).toBe(
      "Il portale Agenzia delle Entrate Fatture e Corrispettivi non risponde al momento. Non dipende da te né da ScontrinoZero. Riprova tra qualche minuto.",
    );
  });

  it("returns the same portal-down message regardless of the specific 5xx code", () => {
    const result = getUserFacingAdeErrorMessage(
      new AdePortalError(503, "setUserChoice failed with status 503"),
      FALLBACK,
    );
    expect(result.message).toContain("non risponde al momento");
    expect(result.message).not.toContain("503");
  });

  it("returns the fallback for AdePortalError with non-5xx status", () => {
    const result = getUserFacingAdeErrorMessage(
      new AdePortalError(302, "Redirect Location is malformed"),
      FALLBACK,
    );
    expect(result.message).toBe(FALLBACK);
  });

  it("AdeHandshakeError: il portale non risponde, non 'controlla le credenziali'", () => {
    const result = getUserFacingAdeErrorMessage(
      new AdeHandshakeError(400),
      "Verifica fallita. Controlla le credenziali Fisconline.",
    );
    expect(result.message).toContain("non risponde al momento");
    expect(result.message).not.toContain("credenziali");
  });

  it("returns the portal-down message for AdeUnknownOutcomeError (200 non-JSON, unknown outcome)", () => {
    const result = getUserFacingAdeErrorMessage(
      new AdeUnknownOutcomeError(200, "text/html; charset=UTF-8"),
      FALLBACK,
    );
    expect(result.message).toBe(
      "Il portale Agenzia delle Entrate Fatture e Corrispettivi non risponde al momento. Non dipende da te né da ScontrinoZero. Riprova tra qualche minuto.",
    );
    expect(result.passwordExpired).toBeUndefined();
  });

  it("returns the CIE push message for AdeSpidTimeoutError even without a method", () => {
    // Lo lancia solo il polling push di CIE: senza `method` il messaggio non
    // può parlare di SPID, che sul server non ha più un flusso.
    const result = getUserFacingAdeErrorMessage(
      new AdeSpidTimeoutError(12),
      FALLBACK,
    );
    expect(result.message).toBe(
      "Non hai approvato la notifica sull'app CIE ID in tempo. Riprova.",
    );
  });

  it("returns the fallback for AdeSessionExpiredError", () => {
    const result = getUserFacingAdeErrorMessage(
      new AdeSessionExpiredError(),
      FALLBACK,
    );
    expect(result.message).toBe(FALLBACK);
  });

  it("returns the fallback for a generic AdeError", () => {
    const result = getUserFacingAdeErrorMessage(
      new AdeError("ADE_UNKNOWN", "something unexpected"),
      FALLBACK,
    );
    expect(result.message).toBe(FALLBACK);
  });

  it("returns the fallback for a non-Ade Error", () => {
    const result = getUserFacingAdeErrorMessage(
      new Error("totally unrelated"),
      FALLBACK,
    );
    expect(result.message).toBe(FALLBACK);
  });

  it("returns the fallback for a non-Error value", () => {
    const result = getUserFacingAdeErrorMessage("oops", FALLBACK);
    expect(result.message).toBe(FALLBACK);
  });

  describe("method-aware messages (CIE)", () => {
    it("returns the CIE credentials message for AdeAuthError with method cie", () => {
      const result = getUserFacingAdeErrorMessage(
        new AdeAuthError(),
        FALLBACK,
        "cie",
      );
      expect(result.message).toBe(
        "Credenziali CIE ID non valide. Verifica email e password.",
      );
    });

    it("returns the CIE push message for AdeSpidTimeoutError with method cie", () => {
      const result = getUserFacingAdeErrorMessage(
        new AdeSpidTimeoutError(12),
        FALLBACK,
        "cie",
      );
      expect(result.message).toBe(
        "Non hai approvato la notifica sull'app CIE ID in tempo. Riprova.",
      );
    });

    it("keeps the Fisconline credentials message with method fisconline", () => {
      const result = getUserFacingAdeErrorMessage(
        new AdeAuthError(),
        FALLBACK,
        "fisconline",
      );
      expect(result.message).toBe(
        "Credenziali Fisconline non valide. Verifica codice fiscale, password e PIN.",
      );
    });
  });
});

describe("utenza AdE bloccata (ACCOUNT_LOCKED)", () => {
  const FALLBACK_LOCKED = "Verifica fallita.";

  it("non manda l'utente a ricontrollare credenziali che sono giuste", () => {
    const result = getUserFacingAdeErrorMessage(
      new AdeAccountLockedError(),
      FALLBACK_LOCKED,
    );

    expect(result.message).not.toMatch(/non valide/i);
    expect(result.message).not.toMatch(/verifica codice fiscale/i);
  });

  it("dice che l'utenza è bloccata e dove si sblocca", () => {
    const result = getUserFacingAdeErrorMessage(
      new AdeAccountLockedError(),
      FALLBACK_LOCKED,
    );

    expect(result.message).toMatch(/bloccat/i);
    expect(result.message).toMatch(/Agenzia delle Entrate/i);
  });

  it("non è method-aware: il blocco sta sull'utenza, non sui campi", () => {
    const fisconline = getUserFacingAdeErrorMessage(
      new AdeAccountLockedError(),
      FALLBACK_LOCKED,
      "fisconline",
    );
    const cie = getUserFacingAdeErrorMessage(
      new AdeAccountLockedError(),
      FALLBACK_LOCKED,
      "cie",
    );

    expect(cie.message).toBe(fisconline.message);
  });

  it("non è transient: nessun retry sblocca un'utenza", () => {
    expect(isTransientAdeError(new AdeAccountLockedError())).toBe(false);
  });

  it("è un caso utente prevedibile: warn, non issue Sentry (regola 20)", () => {
    expect(isExpectedUserAdeError(new AdeAccountLockedError())).toBe(true);
  });
});

describe("isTransientAdeError", () => {
  it("returns true for AdeNetworkError", () => {
    expect(
      isTransientAdeError(new AdeNetworkError(new Error("ECONNRESET"))),
    ).toBe(true);
  });

  it("returns true for AdeSpidTimeoutError", () => {
    expect(isTransientAdeError(new AdeSpidTimeoutError(30))).toBe(true);
  });

  it("returns true for AdePortalError with 5xx status", () => {
    expect(isTransientAdeError(new AdePortalError(500, "boom"))).toBe(true);
    expect(isTransientAdeError(new AdePortalError(503, "boom"))).toBe(true);
    expect(isTransientAdeError(new AdePortalError(599, "boom"))).toBe(true);
  });

  it("returns true for AdeUnknownOutcomeError (unknown outcome → keep PENDING, not ERROR)", () => {
    expect(
      isTransientAdeError(new AdeUnknownOutcomeError(200, "text/html")),
    ).toBe(true);
  });

  it("returns true for AdeHandshakeError (initLight 400, SCONTRINOZERO-1F)", () => {
    expect(isTransientAdeError(new AdeHandshakeError(400))).toBe(true);
  });

  it("returns false for AdePortalError with 4xx status (permanent: bad input)", () => {
    expect(isTransientAdeError(new AdePortalError(400, "bad request"))).toBe(
      false,
    );
    expect(isTransientAdeError(new AdePortalError(404, "not found"))).toBe(
      false,
    );
  });

  it("returns false for AdePortalError with 3xx status (redirect malformed)", () => {
    expect(isTransientAdeError(new AdePortalError(302, "redirect"))).toBe(
      false,
    );
  });

  it("returns false for AdeAuthError (permanent: wrong credentials)", () => {
    expect(isTransientAdeError(new AdeAuthError())).toBe(false);
  });

  it("returns false for AdePasswordExpiredError (permanent: user action required)", () => {
    expect(isTransientAdeError(new AdePasswordExpiredError())).toBe(false);
  });

  it("returns false for AdeSessionExpiredError", () => {
    expect(isTransientAdeError(new AdeSessionExpiredError())).toBe(false);
  });

  it("returns false for a generic AdeError", () => {
    expect(isTransientAdeError(new AdeError("ADE_UNKNOWN", "boom"))).toBe(
      false,
    );
  });

  it("returns false for a non-Ade Error", () => {
    expect(isTransientAdeError(new Error("unrelated"))).toBe(false);
  });

  it("returns false for a non-Error value", () => {
    expect(isTransientAdeError("oops")).toBe(false);
    expect(isTransientAdeError(null)).toBe(false);
    expect(isTransientAdeError(undefined)).toBe(false);
  });
});

describe("utenza di lavoro (HAR.md #18)", () => {
  const selection = new AdeUtenzaSelectionRequiredError([
    { piva: "11111111111", provenienza: "diretta" as const },
  ]);
  const notAvailable = new AdeUtenzaNotAvailableError("11111111111");

  it("con un solo candidato il messaggio chiede di confermare, non si scusa", () => {
    const { message } = getUserFacingAdeErrorMessage(selection, FALLBACK);
    // Il picker è renderizzato sotto questo testo: dire "non gestiamo questo
    // caso" lo contraddirebbe a schermo (è successo fra slice 2 e slice 3).
    expect(message).toContain("Conferma qui sotto");
    expect(message).not.toMatch(/non gestisce|non è supportato/i);
  });

  it("con più candidati il messaggio chiede di scegliere", () => {
    const many = new AdeUtenzaSelectionRequiredError([
      { piva: "11111111111", provenienza: "diretta" as const },
      { piva: "22222222222", provenienza: "incarico" as const },
    ]);
    const { message } = getUserFacingAdeErrorMessage(many, FALLBACK);
    expect(message).toContain("più partite IVA");
    expect(message).toContain("Scegli qui sotto");
  });

  it("il messaggio per l'utenza non più disponibile indirizza al portale AdE", () => {
    const { message } = getUserFacingAdeErrorMessage(notAvailable, FALLBACK);
    expect(message).toContain("revocato");
    expect(message).toContain("Verifica le abilitazioni");
    // Mai la P.IVA in chiaro in un messaggio che finisce a schermo.
    expect(message).not.toContain("11111111111");
  });

  it("entrambe sono errori d'utente: warn, mai issue Sentry", () => {
    expect(isExpectedUserAdeError(selection)).toBe(true);
    expect(isExpectedUserAdeError(notAvailable)).toBe(true);
  });

  it("nessuna delle due è transient: nessun retry le risolve", () => {
    expect(isTransientAdeError(selection)).toBe(false);
    expect(isTransientAdeError(notAvailable)).toBe(false);
  });
});

describe("isTransientAdeError — AdeNoPartitaIvaError", () => {
  it("returns false: nessun retry può far comparire una P.IVA che non c'è", () => {
    expect(
      isTransientAdeError(new AdeNoPartitaIvaError("wizardTemplate")),
    ).toBe(false);
  });
});

describe("isExpectedUserAdeError", () => {
  it("returns true for AdeAuthError (wrong credentials are user input, not a bug)", () => {
    expect(isExpectedUserAdeError(new AdeAuthError())).toBe(true);
  });

  it("returns true for AdePasswordExpiredError (user must rotate password on portal)", () => {
    expect(isExpectedUserAdeError(new AdePasswordExpiredError())).toBe(true);
  });

  it("returns true for AdeNoPartitaIvaError (utenza senza P.IVA: input, non guasto)", () => {
    expect(
      isExpectedUserAdeError(new AdeNoPartitaIvaError("wizardTemplate")),
    ).toBe(true);
  });

  it("returns false for AdeNetworkError (transient, not user-actionable input)", () => {
    expect(
      isExpectedUserAdeError(new AdeNetworkError(new Error("ECONNRESET"))),
    ).toBe(false);
  });

  it("returns false for AdePortalError (upstream failure, not user input)", () => {
    expect(isExpectedUserAdeError(new AdePortalError(500, "boom"))).toBe(false);
    expect(isExpectedUserAdeError(new AdePortalError(400, "bad"))).toBe(false);
  });

  it("returns false for AdeSpidTimeoutError (transient, retry path)", () => {
    expect(isExpectedUserAdeError(new AdeSpidTimeoutError(30))).toBe(false);
  });

  it("returns false for AdeUnknownOutcomeError (unknown outcome, not user input)", () => {
    expect(
      isExpectedUserAdeError(new AdeUnknownOutcomeError(200, "text/html")),
    ).toBe(false);
  });

  it("returns false for AdeSessionExpiredError (internal state, not user input)", () => {
    expect(isExpectedUserAdeError(new AdeSessionExpiredError())).toBe(false);
  });

  it("returns false for a generic AdeError", () => {
    expect(isExpectedUserAdeError(new AdeError("ADE_UNKNOWN", "boom"))).toBe(
      false,
    );
  });

  it("returns false for a non-Ade Error", () => {
    expect(isExpectedUserAdeError(new Error("unrelated"))).toBe(false);
  });

  it("returns false for a non-Error value", () => {
    expect(isExpectedUserAdeError("oops")).toBe(false);
    expect(isExpectedUserAdeError(null)).toBe(false);
    expect(isExpectedUserAdeError(undefined)).toBe(false);
  });
});

/**
 * Produzione, 10/11/2026: sulla Developer API un `AdeAuthError` costruito
 * dalla copia di `errors.ts` del layer delle server action (la cache di
 * sessione AdE è condivisa fra i layer) arrivava ai classificatori della copia
 * del layer `rsc`. Risultato: `ade_failure` su Sentry e "Riprova più tardi" al
 * client, e un transient sarebbe stato marcato ERROR invece di PENDING.
 */
describe("classificazione di errori costruiti da un'altra copia di errors.ts", () => {
  async function otherCopy(): Promise<typeof import("./errors")> {
    vi.resetModules();
    return import("./errors");
  }

  it("credenziali sbagliate: errore utente, non transient, stesso messaggio della copia locale", async () => {
    const other = await otherCopy();
    const err = new other.AdeAuthError("Login failed: invalid credentials");
    expect(other.AdeAuthError).not.toBe(AdeAuthError);
    expect(isExpectedUserAdeError(err)).toBe(true);
    expect(isTransientAdeError(err)).toBe(false);
    expect(getUserFacingAdeErrorMessage(err, FALLBACK)).toEqual(
      getUserFacingAdeErrorMessage(new AdeAuthError(), FALLBACK),
    );
  });

  it("password scaduta: errore utente con passwordExpired", async () => {
    const other = await otherCopy();
    const err = new other.AdePasswordExpiredError();
    expect(isExpectedUserAdeError(err)).toBe(true);
    expect(getUserFacingAdeErrorMessage(err, FALLBACK).passwordExpired).toBe(
      true,
    );
  });

  it("rete, timeout push, 5xx ed esito ignoto: transient (la riga resta PENDING)", async () => {
    const other = await otherCopy();
    expect(
      isTransientAdeError(new other.AdeNetworkError(new Error("ECONNRESET"))),
    ).toBe(true);
    expect(isTransientAdeError(new other.AdeSpidTimeoutError(30))).toBe(true);
    expect(isTransientAdeError(new other.AdePortalError(503, "down"))).toBe(
      true,
    );
    expect(
      isTransientAdeError(new other.AdeUnknownOutcomeError(200, "text/html")),
    ).toBe(true);
  });

  it("un 4xx del portale dall'altra copia resta non transient", async () => {
    const other = await otherCopy();
    expect(isTransientAdeError(new other.AdePortalError(400, "bad"))).toBe(
      false,
    );
  });
});

/**
 * Il codice che `commercial_documents.not_transmitted_reason` registra quando
 * un'emissione si ferma prima di qualunque trasmissione (migrazione 0048).
 */
describe("notTransmittedReason", () => {
  it.each([
    [new AdeAuthError(), "ADE_AUTH_FAILED"],
    [new AdePasswordExpiredError(), "ADE_PASSWORD_EXPIRED"],
    [new AdeAccountLockedError(), "ADE_ACCOUNT_LOCKED"],
    [new AdeNoPartitaIvaError("wizardTemplate"), "ADE_NO_PARTITA_IVA"],
    [new AdeUtenzaSelectionRequiredError([]), "ADE_UTENZA_SELECTION_REQUIRED"],
    [new AdeUtenzaNotAvailableError("12345678901"), "ADE_UTENZA_NOT_AVAILABLE"],
  ])("un rifiuto al login o sull'utenza (%o) dà il suo codice", (err, code) => {
    expect(notTransmittedReason(err)).toBe(code);
  });

  it("anche la riautenticazione CIE/SPID: un 401 non registra niente", async () => {
    const { AdeReauthRequiredError } = await import("./errors");
    expect(notTransmittedReason(new AdeReauthRequiredError("cie"))).toBe(
      "ADE_REAUTH_REQUIRED",
    );
  });

  it.each([
    ["rete", new AdeNetworkError(new Error("ECONNRESET"))],
    ["5xx", new AdePortalError(503, "down")],
    ["4xx del portale", new AdePortalError(400, "bad")],
    ["handshake", new AdeHandshakeError(400)],
    ["esito ignoto", new AdeUnknownOutcomeError(200, "text/html")],
    ["sessione scaduta Fisconline", new AdeSessionExpiredError()],
    ["errore generico", new Error("documento non valido")],
    ["AdeError grezzo", new AdeError("ADE_CHANGE_PW_SAME", "x")],
  ])("%s: nessuna certezza, null", (_label, err) => {
    expect(notTransmittedReason(err)).toBeNull();
  });

  it("valori che non sono errori: null", () => {
    expect(notTransmittedReason("oops")).toBeNull();
    expect(notTransmittedReason(undefined)).toBeNull();
  });
});
