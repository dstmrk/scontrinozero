// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  AdeAccountLockedError,
  AdeAuthError,
  AdeError,
  AdeNetworkError,
  AdeNoPartitaIvaError,
  AdePasswordExpiredError,
  AdeHandshakeError,
  AdePortalError,
  AdeReauthRequiredError,
  AdeSpidTimeoutError,
  AdeUtenzaNotAvailableError,
  AdeUtenzaSelectionRequiredError,
} from "./errors";
import {
  RECORDED_VERIFY_OUTCOMES,
  classifyAdeLoginFailure,
  isOutcomeOnStoredCredentials,
  loginRejectionOutcome,
} from "./verify-outcome";

/**
 * Il vocabolario è metà di un contratto: l'altra metà è il CHECK della
 * migrazione 0038. Questi test coprono il lato TypeScript — che la
 * classificazione non collassi casi distinti — mentre l'allineamento col DB
 * è garantito dal fatto che un valore fuori CHECK fa fallire la UPDATE, che
 * è best-effort per costruzione (PR #957).
 */
describe("classifyAdeLoginFailure", () => {
  it.each([
    [new AdeAuthError(), "auth_error"],
    [new AdeAccountLockedError(), "account_locked"],
    [new AdePasswordExpiredError(), "password_expired"],
    [
      new AdeUtenzaSelectionRequiredError([
        { piva: "07790350966", provenienza: "diretta" },
      ]),
      "utenza_selection_required",
    ],
    [new AdeUtenzaNotAvailableError("07790350966"), "utenza_not_available"],
    [new AdeNoPartitaIvaError("wizard"), "no_partita_iva"],
    [new AdeReauthRequiredError("cie"), "reauth_required"],
  ])("mappa %s sul proprio esito", (err, expected) => {
    expect(classifyAdeLoginFailure(err)).toBe(expected);
  });

  it.each([
    ["rete", new AdeNetworkError(new Error("ECONNRESET"))],
    ["timeout push", new AdeSpidTimeoutError(30)],
    ["5xx del portale", new AdePortalError(503, "Service Unavailable")],
    ["initLight 400", new AdeHandshakeError(400)],
  ])("classifica %s come transitorio", (_label, err) => {
    // Un guasto temporaneo non è una causa di abbandono: tenerlo separato
    // evita di leggere un downtime AdE come un problema di onboarding.
    expect(classifyAdeLoginFailure(err)).toBe("transient");
  });

  it("un 4xx del portale NON è transitorio", () => {
    expect(
      classifyAdeLoginFailure(new AdePortalError(400, "Bad Request")),
    ).toBe("failure");
  });

  it("un errore sconosciuto ricade su 'failure' invece di restare muto", () => {
    expect(classifyAdeLoginFailure(new Error("boh"))).toBe("failure");
    expect(classifyAdeLoginFailure(new AdeError("X", "ignoto"))).toBe(
      "failure",
    );
    expect(classifyAdeLoginFailure("una stringa")).toBe("failure");
    expect(classifyAdeLoginFailure(undefined)).toBe("failure");
  });

  it("ogni valore prodotto appartiene al vocabolario", () => {
    const errors: unknown[] = [
      new AdeAuthError(),
      new AdePasswordExpiredError(),
      new AdeUtenzaSelectionRequiredError([]),
      new AdeUtenzaNotAvailableError("07790350966"),
      new AdeNoPartitaIvaError("wizard"),
      new AdeReauthRequiredError("cie"),
      new AdeNetworkError(new Error("x")),
      new Error("boh"),
    ];

    for (const err of errors) {
      expect(RECORDED_VERIFY_OUTCOMES).toContain(classifyAdeLoginFailure(err));
    }
  });
});

describe("loginRejectionOutcome", () => {
  it.each([
    [new AdeAuthError(), "auth_error"],
    [new AdePasswordExpiredError(), "password_expired"],
    [new AdeAccountLockedError(), "account_locked"],
  ])("riconosce %s come rifiuto delle credenziali", (err, expected) => {
    expect(loginRejectionOutcome(err)).toBe(expected);
  });

  it.each([
    // Il login è riuscito: un nuovo tentativo non è un login fallito in più
    // sull'utenza, quindi non avvicina il blocco.
    ["utenza da scegliere", new AdeUtenzaSelectionRequiredError([])],
    ["incarico revocato", new AdeUtenzaNotAvailableError("07790350966")],
    ["nessuna P.IVA", new AdeNoPartitaIvaError("wizard")],
    // Un guasto passa da solo: fermare i login per un 503 bloccherebbe la
    // cassa per un problema che non è delle credenziali.
    ["rete", new AdeNetworkError(new Error("ECONNRESET"))],
    ["5xx del portale", new AdePortalError(503, "Service Unavailable")],
    ["sessione interattiva da rifare", new AdeReauthRequiredError("cie")],
    ["errore sconosciuto", new Error("boh")],
  ])("non tratta %s come rifiuto", (_label, err) => {
    expect(loginRejectionOutcome(err)).toBeNull();
  });
});

describe("RECORDED_VERIFY_OUTCOMES", () => {
  it("non contiene duplicati: un doppione spaccherebbe un GROUP BY in due", () => {
    expect(new Set(RECORDED_VERIFY_OUTCOMES).size).toBe(
      RECORDED_VERIFY_OUTCOMES.length,
    );
  });

  it("include i tre esiti che nessun errore di login produce", () => {
    // Non escono da `classifyAdeLoginFailure` — arrivano dai rami post-login e
    // dal backfill della 0038 — ma il CHECK li pretende lo stesso.
    expect(RECORDED_VERIFY_OUTCOMES).toContain("success");
    expect(RECORDED_VERIFY_OUTCOMES).toContain("piva_conflict");
    expect(RECORDED_VERIFY_OUTCOMES).toContain("unknown_pre_tracking");
  });
});

describe("isOutcomeOnStoredCredentials", () => {
  const savedAt = new Date("2026-11-06T09:35:44.000Z");

  it("vero quando l'esito è quello cercato e segue l'ultimo salvataggio", () => {
    expect(
      isOutcomeOnStoredCredentials(
        {
          lastVerifyOutcome: "auth_error",
          lastVerifyAt: new Date("2026-11-06T09:35:50.000Z"),
          updatedAt: savedAt,
        },
        "auth_error",
      ),
    ).toBe(true);
  });

  it("vero anche a parità di istante: l'esito non può precedere il salvataggio che descrive", () => {
    expect(
      isOutcomeOnStoredCredentials(
        {
          lastVerifyOutcome: "auth_error",
          lastVerifyAt: savedAt,
          updatedAt: savedAt,
        },
        "auth_error",
      ),
    ).toBe(true);
  });

  it("falso quando le credenziali sono state risalvate dopo l'esito", () => {
    expect(
      isOutcomeOnStoredCredentials(
        {
          lastVerifyOutcome: "auth_error",
          lastVerifyAt: new Date("2026-11-06T09:30:00.000Z"),
          updatedAt: savedAt,
        },
        "auth_error",
      ),
    ).toBe(false);
  });

  it("falso su un esito diverso o senza istante registrato", () => {
    expect(
      isOutcomeOnStoredCredentials(
        {
          lastVerifyOutcome: "account_locked",
          lastVerifyAt: savedAt,
          updatedAt: savedAt,
        },
        "auth_error",
      ),
    ).toBe(false);
    expect(
      isOutcomeOnStoredCredentials(
        {
          lastVerifyOutcome: "auth_error",
          lastVerifyAt: null,
          updatedAt: savedAt,
        },
        "auth_error",
      ),
    ).toBe(false);
  });
});
