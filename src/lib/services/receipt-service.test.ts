// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import { AdeReauthRequiredError } from "@/lib/ade/errors";

// --- Mocks ---

const mockFetchAdePrerequisites = vi.fn();
vi.mock("@/lib/server-auth", () => ({
  fetchAdePrerequisites: (...args: unknown[]) =>
    mockFetchAdePrerequisites(...args),
  // Helper puro (PR #752): mappa AdePrerequisites → WithAdeSessionParams.
  // Mockato con la mappatura reale così `withAdeSession` riceve params validi.
  toAdeSessionParams: (
    businessId: string,
    prerequisites: { method: string; [k: string]: unknown },
  ) =>
    prerequisites.method === "cie"
      ? { businessId, method: "cie" }
      : {
          businessId,
          method: "fisconline",
          credentials: {
            codiceFiscale: prerequisites.codiceFiscale,
            password: prerequisites.password,
            pin: prerequisites.pin,
          },
        },
}));

const mockLimit = vi.fn();
// `.where()` serve due chiamanti: i lookup doc usano `.limit()`, mentre
// findClaimedTransactionIds (PR #653) awaita direttamente `.where()`.
// Il thenable risolve [] (nessun idtrx già rivendicato → il match regge).
const mockWhere = vi.fn((..._args: unknown[]) => ({
  limit: mockLimit,
  then: (onFulfilled: (rows: unknown[]) => unknown) => onFulfilled([]),
}));
const mockFrom = vi.fn((..._args: unknown[]) => ({ where: mockWhere }));
const mockSelect = vi.fn((..._args: unknown[]) => ({ from: mockFrom }));

const mockDocumentReturning = vi.fn();
const mockOnConflictDoNothing = vi.fn(() => ({
  returning: mockDocumentReturning,
}));
const mockDocumentInsertValues = vi.fn((_values: Record<string, unknown>) => ({
  onConflictDoNothing: mockOnConflictDoNothing,
}));
const mockLinesInsertValues = vi.fn(async (_values: unknown) => undefined);

const mockInsert = vi.fn();

// claim CAS (P1.3): db.update().set().where().returning() → rows rivendicate.
// Default: claim vinto (1 riga). Override con mockResolvedValueOnce([]) per simulare
// un retry concorrente che perde la corsa.
// L'UPDATE ad ACCEPTED e quella di finalize-recovery leggono da qui il
// timestamp fiscale con cui rispondono al client (migrazione 0031): la riga
// restituita deve portarlo, come lo porterebbe il DB.
const mockClaimReturning = vi.fn(async (..._args: unknown[]) => [
  {
    id: "doc-claimed",
    adeRegisteredAt: new Date("2026-08-18T17:05:10.000Z"),
  },
]);
// `.where()` è terminale per gli UPDATE post-AdE (awaited direttamente → undefined)
// ma il claim CAS vi concatena `.returning()`. Il thenable soddisfa entrambi.
const mockUpdateWhere = vi.fn((..._args: unknown[]) => ({
  returning: mockClaimReturning,
  then: (onFulfilled: (value: undefined) => unknown) => onFulfilled(undefined),
}));
const mockUpdateSet = vi.fn((_set: Record<string, unknown>) => ({
  where: mockUpdateWhere,
}));
const mockUpdate = vi.fn((..._args: unknown[]) => ({ set: mockUpdateSet }));

const mockTransaction = vi.fn(
  async (callback: (tx: unknown) => Promise<unknown>) => {
    const tx = { select: mockSelect, insert: mockInsert, update: mockUpdate };
    return callback(tx);
  },
);

vi.mock("@/db", () => ({
  getDb: vi.fn(() => ({
    select: mockSelect,
    insert: mockInsert,
    update: mockUpdate,
    transaction: mockTransaction,
  })),
}));

vi.mock("@/db/schema", () => ({
  commercialDocuments: "commercial-documents-table",
  commercialDocumentLines: "commercial-document-lines-table",
}));

const mockLogin = vi.fn();
const mockLogout = vi.fn();
const mockSubmitSale = vi.fn();
// Lookup AdE pre-retry (PR #653): default "nessun match" → il recovery
// procede col re-submit come prima. Override per-test per match/ambiguous/throw.
const mockSearchDocuments = vi.fn(async (..._args: unknown[]) => ({
  totalCount: 0,
  elencoRisultati: [] as unknown[],
}));
const mockAdeClient = {
  login: mockLogin,
  logout: mockLogout,
  submitSale: mockSubmitSale,
  searchDocuments: mockSearchDocuments,
};
// withAdeSession (PR #624) sostituisce createAdeClient + login/logout manuali.
// Il mock riproduce il ciclo mock-mode: login → fn(client) → logout nel finally,
// così le asserzioni su mockLogin/mockLogout/mockSubmitSale restano valide.
const mockIsInteractiveSessionMissing = vi.fn((..._args: unknown[]) => false);
vi.mock("@/lib/ade", () => ({
  getAdeMode: () => "mock",
  isInteractiveSessionMissing: (...args: unknown[]) =>
    mockIsInteractiveSessionMissing(...args),
  withAdeSession: async (
    params: { credentials: unknown },
    fn: (client: typeof mockAdeClient) => unknown,
  ) => {
    await mockAdeClient.login(params.credentials);
    try {
      return await fn(mockAdeClient);
    } finally {
      await mockAdeClient.logout();
    }
  },
}));

// Payload coerente di default (VALID_INPUT = 2 × 10,00 = 20,00): la sentinella
// invariante #57 in runSubmitSale legge documentoCommerciale.ammontareComplessivo
// e vendita[].importo, che devono riconciliare al cent. Override per-test con
// mockReturnValueOnce per simulare un payload incoerente.
const mockMapSaleToAdePayload = vi.fn((..._args: unknown[]) => ({
  mapped: true,
  documentoCommerciale: {
    ammontareComplessivo: "20.00000000",
    vendita: [{ tipo: "PC", importo: "20.00" }],
  },
}));
vi.mock("@/lib/ade/mapper", () => ({
  mapSaleToAdePayload: (...args: unknown[]) => mockMapSaleToAdePayload(...args),
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

// --- Fixtures ---

import type { SubmitReceiptInput } from "@/types/cassa";
import { hashSaleRequest } from "./request-hash";

const FAKE_PREREQUISITES = {
  codiceFiscale: "decrypted-value",
  password: "decrypted-value",
  pin: "decrypted-value",
  cedentePrestatore: { built: true },
};
const FAKE_DOCUMENT = { id: "doc-123" };
const FAKE_ADE_RESPONSE = {
  esito: true,
  idtrx: "trx-001",
  progressivo: "001",
  registeredAt: "2026-08-18T17:05:10.000Z",
  errori: [],
};

const VALID_INPUT: SubmitReceiptInput = {
  businessId: "biz-789",
  lines: [
    {
      id: "line-1",
      description: "Pizza margherita",
      quantity: 2,
      grossUnitPrice: 10.0,
      vatCode: "10",
    },
  ],
  paymentMethod: "PC",
  idempotencyKey: "550e8400-e29b-41d4-a716-446655440000",
};

// --- Tests ---

/** Origine dalla web app: il titolare, oggi l'unico membro (issue #1099). */
const UI_ORIGIN = { memberId: "member-owner" };

describe("emitReceiptForBusiness", () => {
  beforeEach(() => {
    // resetAllMocks, non clearAllMocks: svuota anche le code *Once e gli
    // override (mockRejectedValue sugli UPDATE, sul claim...) lasciati dal
    // test precedente, e riporta ogni mock all'implementazione passata a
    // vi.fn(impl) qui sopra. Con clearAllMocks la suite passava solo
    // nell'ordine di dichiarazione (sequence.shuffle).
    vi.resetAllMocks();
    process.env.ADE_MODE = "mock";

    mockFetchAdePrerequisites.mockResolvedValue(FAKE_PREREQUISITES);
    mockIsInteractiveSessionMissing.mockReturnValue(false);

    mockTransaction.mockImplementation(
      async (callback: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          select: mockSelect,
          insert: mockInsert,
          update: mockUpdate,
          execute: vi.fn().mockResolvedValue(undefined),
        };
        return callback(tx);
      },
    );

    mockInsert.mockImplementation((table: unknown) => {
      if (table === "commercial-documents-table") {
        return { values: mockDocumentInsertValues };
      }
      return { values: mockLinesInsertValues };
    });
    mockDocumentReturning.mockResolvedValue([FAKE_DOCUMENT]);

    mockLogin.mockResolvedValue({});
    mockSubmitSale.mockResolvedValue(FAKE_ADE_RESPONSE);
    mockLogout.mockResolvedValue(undefined);
    mockSearchDocuments.mockResolvedValue({
      totalCount: 0,
      elencoRisultati: [],
    });
  });

  it("happy path: emette scontrino e ritorna documentId e adeTransactionId", async () => {
    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.error).toBeUndefined();
    expect(result.documentId).toBe("doc-123");
    expect(result.adeTransactionId).toBe("trx-001");
    expect(result.adeProgressive).toBe("001");
    expect(mockLogin).toHaveBeenCalledWith({
      codiceFiscale: "decrypted-value",
      password: "decrypted-value",
      pin: "decrypted-value",
    });
    expect(mockSubmitSale).toHaveBeenCalled();
    expect(mockLogout).toHaveBeenCalled();
  });

  // Migrazione 0031: la riga nasce col DEFAULT now() dell'INSERT, che precede
  // la risposta AdE della latenza del round-trip (2-5s). E' questa UPDATE a
  // sostituirlo con l'istante autorevole. Vale per le vendite quanto per gli
  // annulli: il timestamp fiscale non e' mai il nostro createdAt.
  it("scrive adeRegisteredAt dal registeredAt della risposta AdE", async () => {
    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    const acceptedSet = mockUpdateSet.mock.calls
      .map((c) => c[0])
      .find((set) => set.status === "ACCEPTED");

    expect(acceptedSet?.adeRegisteredAt).toEqual(
      new Date("2026-08-18T17:05:10.000Z"),
    );
  });

  // Il risultato alimenta la stampa termica subito dopo l'emissione
  // (`receipt-success.tsx`): se tornasse `createdAt` la carta porterebbe un
  // orario diverso dal PDF e dalla ricevuta pubblica, che leggono la colonna.
  it("restituisce adeRegisteredAt, non il createdAt della riga", async () => {
    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.adeRegisteredAt).toBe("2026-08-18T17:05:10.000Z");
    expect(result).not.toHaveProperty("createdAt");
  });

  // Sovrascrivere con undefined su una colonna NOT NULL nasconderebbe la
  // differenza fra "l'AdE non ce l'ha detto" e "non volevamo toccarla".
  it("omette adeRegisteredAt quando la risposta AdE non porta registeredAt", async () => {
    mockSubmitSale.mockResolvedValue({
      esito: true,
      idtrx: "trx-001",
      progressivo: "001",
      errori: [],
    });

    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    const acceptedSet = mockUpdateSet.mock.calls
      .map((c) => c[0])
      .find((set) => set.status === "ACCEPTED");

    expect(acceptedSet).not.toHaveProperty("adeRegisteredAt");
  });

  it("CIE senza sessione interattiva → reauthRequired, nessun documento inserito", async () => {
    mockFetchAdePrerequisites.mockResolvedValue({
      method: "cie",
      cedentePrestatore: { built: true },
    });
    mockIsInteractiveSessionMissing.mockReturnValue(true);

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.reauthRequired).toBe("cie");
    expect(result.documentId).toBeUndefined();
    // Nessun documento fiscale inserito né trasmesso.
    expect(mockDocumentInsertValues).not.toHaveBeenCalled();
    expect(mockSubmitSale).not.toHaveBeenCalled();
  });

  it("SPID senza sessione adottata → reauthRequired col metodo spid", async () => {
    // Il metodo arriva al banner, che a un utente SPID chiede un nuovo accesso
    // SPID dall'app invece della notifica CIE.
    mockFetchAdePrerequisites.mockResolvedValue({
      method: "spid",
      cedentePrestatore: { built: true },
    });
    mockIsInteractiveSessionMissing.mockReturnValue(true);

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.reauthRequired).toBe("spid");
    expect(mockDocumentInsertValues).not.toHaveBeenCalled();
  });

  it("SPID: sessione scaduta in-flight → il metodo viene dall'errore", async () => {
    mockFetchAdePrerequisites.mockResolvedValue({
      method: "spid",
      cedentePrestatore: { built: true },
    });
    mockIsInteractiveSessionMissing.mockReturnValue(false);
    mockSubmitSale.mockRejectedValue(new AdeReauthRequiredError("spid"));

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.reauthRequired).toBe("spid");
  });

  it("PR #707 — CIE: sessione scaduta in-flight (AdeReauthRequiredError) → reauthRequired + riga marcata ERROR", async () => {
    mockFetchAdePrerequisites.mockResolvedValue({
      method: "cie",
      cedentePrestatore: { built: true },
    });
    mockIsInteractiveSessionMissing.mockReturnValue(false);
    mockSubmitSale.mockRejectedValue(new AdeReauthRequiredError("cie"));

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.reauthRequired).toBe("cie");
    // submitSale tentato ma AdE ha rifiutato la sessione (401). A differenza dei
    // transient (esito ignoto → PENDING obbligatorio, PR #668), qui il 401
    // garantisce che il documento NON è registrato: marchiamo ERROR così la riga
    // esce dallo stato PENDING ghost perpetuo nello storico (PR #707).
    expect(mockSubmitSale).toHaveBeenCalled();
    const updateSets = mockUpdateSet.mock.calls.map((c) => c[0].status);
    expect(updateSets).toContain("ERROR");
  });

  it("PR #707 — reauth in-flight: UPDATE a ERROR fallito è swallowed, reauthRequired invariato", async () => {
    mockFetchAdePrerequisites.mockResolvedValue({
      method: "cie",
      cedentePrestatore: { built: true },
    });
    mockIsInteractiveSessionMissing.mockReturnValue(false);
    mockSubmitSale.mockRejectedValue(new AdeReauthRequiredError("cie"));
    // Best-effort: se l'UPDATE a ERROR fallisce, il servizio non deve propagare
    // l'errore — l'utente vede comunque il prompt di ricollegamento.
    mockUpdateWhere.mockRejectedValueOnce(new Error("db down"));

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.reauthRequired).toBe("cie");
    const { logger } = await import("@/lib/logger");
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: expect.any(String) }),
      expect.stringContaining("Failed to mark document as ERROR"),
    );
  });

  it("L2: defensive branch — transaction returns row without id → internal error + critical log", async () => {
    // TS garantisce txResult.id se !alreadyExists, ma il branch resta come
    // safety net contro drift Drizzle / edge case su onConflictDoNothing.
    // Coverage del logger.error con businessId + idempotencyKey + critical.
    mockDocumentReturning.mockResolvedValue([{} as { id?: string }]);

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.error).toContain("Errore interno");
    expect(mockSubmitSale).not.toHaveBeenCalled();

    const { logger } = await import("@/lib/logger");
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        businessId: VALID_INPUT.businessId,
        idempotencyKey: VALID_INPUT.idempotencyKey,
        critical: true,
      }),
      "Transaction returned no document ID",
    );
  });

  it("salva apiKeyId nel documento quando fornito", async () => {
    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(VALID_INPUT, { apiKeyId: "api-key-uuid-123" });

    const insertValuesArg = mockDocumentInsertValues.mock.calls[0][0];
    expect(insertValuesArg.apiKeyId).toBe("api-key-uuid-123");
    // Via API l'autore è la chiave: nessun membro (issue #1099).
    expect(insertValuesArg.createdBy).toBeNull();
  });

  it("dalla web app salva il membro come autore e apiKeyId null", async () => {
    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    const insertValuesArg = mockDocumentInsertValues.mock.calls[0][0];
    expect(insertValuesArg.apiKeyId).toBeNull();
    // Dalla web app l'autore è il membro che opera (issue #1099).
    expect(insertValuesArg.createdBy).toBe("member-owner");
  });

  it("ritorna errore se le credenziali AdE non sono trovate", async () => {
    mockFetchAdePrerequisites.mockResolvedValue({
      error: "Credenziali AdE non trovate. Completa la configurazione.",
    });

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.error).toContain("Credenziali");
    expect(mockInsert).not.toHaveBeenCalled();
  });

  // Issue #1099: dopo lo stop dei login per password scaduta il codice deve
  // arrivare al chiamante: la cassa apre il cambio password, `/api/v1`
  // risponde 409 ADE_PASSWORD_EXPIRED come prima dello stop.
  it("porta al chiamante il codice di password scaduta dei prerequisiti", async () => {
    const expired = {
      error: "La password Fisconline è scaduta.",
      code: "ADE_PASSWORD_EXPIRED",
      passwordExpired: true,
    };
    mockFetchAdePrerequisites.mockResolvedValue(expired);

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result).toEqual(expired);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("ritorna errore se il codice lotteria non rispetta il formato", async () => {
    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(
      {
        ...VALID_INPUT,
        paymentMethod: "PE",
        lotteryCode: "TOOLONG99",
      },
      UI_ORIGIN,
    );

    expect(result.error).toMatch(/lotteria/i);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("ritorna errore se importo < €1 con codice lotteria PE", async () => {
    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(
      {
        ...VALID_INPUT,
        paymentMethod: "PE",
        lotteryCode: "YYWLR30G",
        lines: [
          {
            id: "l1",
            description: "Caramella",
            quantity: 1,
            grossUnitPrice: 0.5,
            vatCode: "22",
          },
        ],
      },
      UI_ORIGIN,
    );

    expect(result.error).toMatch(/importo minimo/i);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("accetta esattamente €1,00 con codice lotteria (no IEEE-754 falso negativo)", async () => {
    // 0.1 * 10 = 0.9999999999999999 in IEEE-754; Math.round(0.9999... * 100) = 100 → accettato
    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(
      {
        ...VALID_INPUT,
        paymentMethod: "PE",
        lotteryCode: "YYWLR30G",
        lines: [
          {
            id: "l1",
            description: "Prodotto",
            quantity: 10,
            grossUnitPrice: 0.1, // 10 × 0.1 = 1.00 nominalmente (float instabile)
            vatCode: "22",
          },
        ],
      },
      UI_ORIGIN,
    );

    // Should NOT be rejected by the lottery threshold (€1.00 is the minimum)
    expect(result.error).not.toBe(
      "Il codice lotteria richiede un importo minimo di €1,00.",
    );
  });

  it("idempotency: ritorna IDs esistenti se il documento è già ACCEPTED", async () => {
    mockDocumentReturning.mockResolvedValue([]); // Conflict
    mockLimit.mockResolvedValueOnce([
      {
        id: "doc-existing",
        status: "ACCEPTED",
        adeTransactionId: "trx-existing",
        adeProgressive: "progressive-existing",
      },
    ]);

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.error).toBeUndefined();
    expect(result.documentId).toBe("doc-existing");
    expect(mockLogin).not.toHaveBeenCalled();
  });

  it("P1.4: stessa key + payload diverso → IDEMPOTENCY_PAYLOAD_MISMATCH", async () => {
    mockDocumentReturning.mockResolvedValue([]); // conflict
    mockLimit.mockResolvedValueOnce([
      {
        id: "doc-existing",
        status: "ACCEPTED",
        adeTransactionId: "trx-existing",
        adeProgressive: "prog",
        requestHash: "hash-di-un-payload-completamente-diverso",
      },
    ]);

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.code).toBe("IDEMPOTENCY_PAYLOAD_MISMATCH");
    // Nessun ritorno fuorviante del documento precedente.
    expect(result.documentId).toBeUndefined();
    expect(mockLogin).not.toHaveBeenCalled();
  });

  it("retry di uno scontrino con abbuono: stessa key, NIENTE mismatch", async () => {
    // Regressione: il ricalcolo dell'hash sul conflitto ometteva
    // `globalDiscount`, quindi divergeva da quello scritto all'INSERT. Un
    // retry legittimo (documento PENDING, esito AdE ignoto) veniva rifiutato
    // come payload diverso e all'utente si diceva di cambiare
    // idempotencyKey — proprio l'azione che rischia il doppione fiscale.
    const { hashSaleRequest } = await import("./request-hash");
    const input = { ...VALID_INPUT, globalDiscount: 0.4 };
    const storedHash = hashSaleRequest({
      lines: input.lines,
      paymentMethod: input.paymentMethod,
      lotteryCode: null,
      globalDiscount: 0.4,
    });

    mockDocumentReturning.mockResolvedValue([]); // conflict
    mockLimit.mockResolvedValueOnce([
      {
        id: "doc-existing",
        status: "ACCEPTED",
        adeTransactionId: "trx-existing",
        adeProgressive: "prog",
        requestHash: storedHash,
      },
    ]);

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(input, UI_ORIGIN);

    expect(result.code).toBeUndefined();
    expect(result.documentId).toBe("doc-existing");
  });

  it("stessa key ma sconto di riga diverso → IDEMPOTENCY_PAYLOAD_MISMATCH", async () => {
    // Regressione speculare: `lineDiscount` non entrava nella forma canonica,
    // quindi due scontrini con corrispettivi diversi passavano per replay e
    // il secondo tornava il documento del primo.
    const { hashSaleRequest } = await import("./request-hash");
    const storedHash = hashSaleRequest({
      lines: [{ ...VALID_INPUT.lines[0], lineDiscount: 1 }],
      paymentMethod: "PC",
      lotteryCode: null,
    });

    mockDocumentReturning.mockResolvedValue([]); // conflict
    mockLimit.mockResolvedValueOnce([
      {
        id: "doc-existing",
        status: "ACCEPTED",
        adeTransactionId: "trx-existing",
        adeProgressive: "prog",
        requestHash: storedHash,
      },
    ]);

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(
      {
        ...VALID_INPUT,
        lines: [{ ...VALID_INPUT.lines[0], lineDiscount: 5 }],
      },
      UI_ORIGIN,
    );

    expect(result.code).toBe("IDEMPOTENCY_PAYLOAD_MISMATCH");
    expect(result.documentId).toBeUndefined();
  });

  it("P1.4: stessa key + stesso payload → idempotenza OK (hash combacia)", async () => {
    mockDocumentReturning.mockResolvedValue([]); // conflict
    mockLimit.mockResolvedValueOnce([
      {
        id: "doc-existing",
        status: "ACCEPTED",
        adeTransactionId: "trx-existing",
        adeProgressive: "prog",
        requestHash: hashSaleRequest({
          lines: VALID_INPUT.lines,
          paymentMethod: VALID_INPUT.paymentMethod,
          lotteryCode: null,
        }),
      },
    ]);

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.code).toBeUndefined();
    expect(result.documentId).toBe("doc-existing");
  });

  it("P1.4: riga storica con requestHash NULL non rompe l'idempotenza (fallback)", async () => {
    mockDocumentReturning.mockResolvedValue([]); // conflict
    mockLimit.mockResolvedValueOnce([
      {
        id: "doc-old",
        status: "ACCEPTED",
        adeTransactionId: "trx-old",
        adeProgressive: "prog-old",
        requestHash: null,
      },
    ]);

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.code).toBeUndefined();
    expect(result.documentId).toBe("doc-old");
  });

  it("idempotency: PENDING fresh ritorna code PENDING_IN_PROGRESS", async () => {
    mockDocumentReturning.mockResolvedValue([]);
    mockLimit.mockResolvedValueOnce([
      {
        id: "doc-123",
        status: "PENDING",
        adeTransactionId: null,
        adeProgressive: null,
        // fresh: aggiornato 10 secondi fa (staleness gated su updatedAt)
        createdAt: new Date(Date.now() - 10_000),
        updatedAt: new Date(Date.now() - 10_000),
      },
    ]);

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.code).toBe("PENDING_IN_PROGRESS");
    expect(result.error).toBeDefined();
    // La riga esistente è ancora aperta: il client deve poterla seguire.
    expect(result.documentId).toBe("doc-123");
    expect(mockLogin).not.toHaveBeenCalled();
  });

  it("P1.3 follow-up: retry sfalsato durante un claim in volo (updatedAt appena bumpato) ritorna PENDING_IN_PROGRESS senza ri-sottomettere", async () => {
    mockDocumentReturning.mockResolvedValue([]);
    // createdAt vecchio (>30 min) MA updatedAt appena bumpato: un claim
    // concorrente (retry A) ha già rivendicato la riga ed è in volo su submitSale.
    // Gateando la staleness su updatedAt, il retry B vede la riga come "recente"
    // e ritorna in-progress senza vincere un secondo claim → niente doppio
    // documento fiscale su AdE. Con la vecchia logica (createdAt) entrava in
    // recovery e poteva ri-sottomettere.
    mockLimit.mockResolvedValueOnce([
      {
        id: "doc-123",
        status: "PENDING",
        adeTransactionId: null,
        adeProgressive: null,
        createdAt: new Date(Date.now() - 35 * 60 * 1000),
        updatedAt: new Date(Date.now() - 2_000),
      },
    ]);

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.code).toBe("PENDING_IN_PROGRESS");
    // CRITICO: nessun secondo claim, nessun doppio submitSale ad AdE.
    expect(mockLogin).not.toHaveBeenCalled();
    expect(mockSubmitSale).not.toHaveBeenCalled();
  });

  it("idempotency: PENDING stale entra in recovery path", async () => {
    mockDocumentReturning.mockResolvedValue([]);
    // createdAt > 30 minuti (default threshold) → stale
    mockLimit.mockResolvedValueOnce([
      {
        id: "doc-123",
        status: "PENDING",
        adeTransactionId: null,
        adeProgressive: null,
        createdAt: new Date(Date.now() - 35 * 60 * 1000),
        updatedAt: new Date(Date.now() - 35 * 60 * 1000),
      },
    ]);

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    // Recovery completata: ritorna ACCEPTED via submitSaleToAde
    expect(result.error).toBeUndefined();
    expect(result.documentId).toBe("doc-123");
    expect(mockLogin).toHaveBeenCalled();
    expect(mockSubmitSale).toHaveBeenCalled();
  });

  it("P1.3: recovery concorrente che perde il claim ritorna PENDING_IN_PROGRESS senza ri-sottomettere", async () => {
    mockDocumentReturning.mockResolvedValue([]);
    mockLimit.mockResolvedValueOnce([
      {
        id: "doc-123",
        status: "PENDING",
        adeTransactionId: null,
        adeProgressive: null,
        createdAt: new Date(Date.now() - 35 * 60 * 1000),
        updatedAt: new Date(Date.now() - 35 * 60 * 1000),
      },
    ]);
    // Claim CAS perso: un altro retry ha già rivendicato la riga (0 righe).
    mockClaimReturning.mockResolvedValueOnce([]);

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.code).toBe("PENDING_IN_PROGRESS");
    expect(result.documentId).toBe("doc-123");
    // CRITICO: nessun doppio submitSale ad AdE dal retry perdente.
    expect(mockLogin).not.toHaveBeenCalled();
    expect(mockSubmitSale).not.toHaveBeenCalled();
  });

  it("idempotency: ERROR stale entra in recovery path", async () => {
    mockDocumentReturning.mockResolvedValue([]);
    mockLimit.mockResolvedValueOnce([
      {
        id: "doc-456",
        status: "ERROR",
        adeTransactionId: null,
        adeProgressive: null,
        createdAt: new Date(Date.now() - 35 * 60 * 1000),
        updatedAt: new Date(Date.now() - 35 * 60 * 1000),
      },
    ]);

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.error).toBeUndefined();
    expect(result.documentId).toBe("doc-456");
    expect(mockSubmitSale).toHaveBeenCalled();
    // Lookup eseguito (default vuoto → none → re-submit).
    expect(mockSearchDocuments).toHaveBeenCalledWith(
      expect.objectContaining({ tipoOperazione: "V" }),
    );
  });

  it("recovery vendita: searchDocuments trova un match → finalize-only, niente submitSale (PR #653)", async () => {
    mockDocumentReturning.mockResolvedValue([]);
    // createdAt fisso: il suo wall-clock italiano (CET) è 23/02/2026 10:06:14.
    const createdAt = new Date("2026-02-23T09:06:14Z");
    mockLimit.mockResolvedValueOnce([
      {
        id: "doc-match",
        status: "PENDING",
        adeTransactionId: null,
        adeProgressive: null,
        createdAt,
        updatedAt: createdAt,
      },
    ]);
    // AdE aveva già accettato: stesso importo (€20.00 = 2000 cents) e stesso istante.
    mockSearchDocuments.mockResolvedValueOnce({
      totalCount: 1,
      elencoRisultati: [
        {
          idtrx: "154294949",
          numeroProgressivo: "DCW2026/5432-1548",
          cfCliente: "",
          data: "23/02/2026 10:06:14",
          tipoOperazione: "V",
          ammontareComplessivo: 20.0,
        },
      ],
    });

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.documentId).toBe("doc-match");
    expect(result.adeTransactionId).toBe("154294949");
    expect(result.adeProgressive).toBe("DCW2026/5432-1548");
    // CRITICO: AdE aveva già accettato → nessun re-submit (niente duplicato fiscale).
    expect(mockSubmitSale).not.toHaveBeenCalled();
  });

  it("recovery vendita: finalize-only scrive ade_registered_at con l'istante AdE, non col nostro (issue #995)", async () => {
    mockDocumentReturning.mockResolvedValue([]);
    // La riga è stale per definizione: il DEFAULT now() dell'INSERT è di
    // minuti precedente all'istante in cui l'AdE ha davvero registrato.
    const createdAt = new Date("2026-02-23T09:06:14Z");
    mockLimit.mockResolvedValueOnce([
      {
        id: "doc-match",
        status: "PENDING",
        adeTransactionId: null,
        adeProgressive: null,
        createdAt,
        updatedAt: createdAt,
      },
    ]);
    mockSearchDocuments.mockResolvedValueOnce({
      totalCount: 1,
      elencoRisultati: [
        {
          idtrx: "154294949",
          numeroProgressivo: "DCW2026/5432-1548",
          cfCliente: "",
          // Wall-clock italiano (CET): 3m16s dopo il nostro createdAt.
          data: "23/02/2026 10:09:30",
          tipoOperazione: "V",
          ammontareComplessivo: 20.0,
        },
      ],
    });

    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(mockUpdateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "ACCEPTED",
        adeTransactionId: "154294949",
        adeRegisteredAt: new Date("2026-02-23T09:09:30Z"),
      }),
    );
  });

  it("recovery vendita: match AdE ambiguo → PENDING_IN_PROGRESS, niente submitSale", async () => {
    mockDocumentReturning.mockResolvedValue([]);
    const createdAt = new Date("2026-02-23T09:06:14Z");
    mockLimit.mockResolvedValueOnce([
      {
        id: "doc-amb",
        status: "PENDING",
        adeTransactionId: null,
        adeProgressive: null,
        createdAt,
        updatedAt: createdAt,
      },
    ]);
    // Due documenti stesso importo nella stessa finestra → conservativo.
    mockSearchDocuments.mockResolvedValueOnce({
      totalCount: 2,
      elencoRisultati: [
        {
          idtrx: "1",
          numeroProgressivo: "DCW2026/5432-1",
          cfCliente: "",
          data: "23/02/2026 10:06:14",
          tipoOperazione: "V",
          ammontareComplessivo: 20.0,
        },
        {
          idtrx: "2",
          numeroProgressivo: "DCW2026/5432-2",
          cfCliente: "",
          data: "23/02/2026 10:06:20",
          tipoOperazione: "V",
          ammontareComplessivo: 20.0,
        },
      ],
    });

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.code).toBe("PENDING_IN_PROGRESS");
    expect(result.documentId).toBe("doc-amb");
    expect(mockSubmitSale).not.toHaveBeenCalled();
  });

  it("recovery vendita: searchDocuments fallisce → fail-safe PENDING_IN_PROGRESS, niente submitSale", async () => {
    mockDocumentReturning.mockResolvedValue([]);
    const createdAt = new Date("2026-02-23T09:06:14Z");
    mockLimit.mockResolvedValueOnce([
      {
        id: "doc-lookup-fail",
        status: "PENDING",
        adeTransactionId: null,
        adeProgressive: null,
        createdAt,
        updatedAt: createdAt,
      },
    ]);
    mockSearchDocuments.mockRejectedValueOnce(new Error("network down"));

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    // Non sappiamo se AdE aveva accettato → mai re-submit (rischio duplicato).
    expect(result.code).toBe("PENDING_IN_PROGRESS");
    expect(result.documentId).toBe("doc-lookup-fail");
    expect(mockSubmitSale).not.toHaveBeenCalled();
  });

  it("PENDING di 10 min NON è stale (soglia a 30 min) — ritorna PENDING_IN_PROGRESS", async () => {
    mockDocumentReturning.mockResolvedValue([]);
    // 10 min: prima entrava in recovery rischiando doppio submitSale ad AdE
    // se la risposta del primo era stata persa in volo. Soglia ora a 30 min.
    mockLimit.mockResolvedValueOnce([
      {
        id: "doc-not-stale",
        status: "PENDING",
        adeTransactionId: null,
        adeProgressive: null,
        createdAt: new Date(Date.now() - 10 * 60 * 1000),
        updatedAt: new Date(Date.now() - 10 * 60 * 1000),
      },
    ]);

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.code).toBe("PENDING_IN_PROGRESS");
    expect(mockSubmitSale).not.toHaveBeenCalled();
  });

  it("idempotency: REJECTED esistente ritorna code ALREADY_REJECTED", async () => {
    mockDocumentReturning.mockResolvedValue([]);
    mockLimit.mockResolvedValueOnce([
      {
        id: "doc-rej",
        status: "REJECTED",
        adeTransactionId: null,
        adeProgressive: null,
        createdAt: new Date(),
      },
    ]);

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.code).toBe("ALREADY_REJECTED");
    expect(mockLogin).not.toHaveBeenCalled();
  });

  it("PR #704: emit con la key di un VOID → IDEMPOTENCY_PAYLOAD_MISMATCH, niente submit", async () => {
    mockDocumentReturning.mockResolvedValue([]); // conflict
    // La riga trovata per questa key è un annullo (VOID), non un'emissione:
    // la key NON appartiene a questo SALE.
    mockLimit.mockResolvedValueOnce([
      {
        id: "void-row",
        kind: "VOID",
        status: "VOID_ACCEPTED",
        adeTransactionId: "trx-void",
        adeProgressive: "prog-void",
        createdAt: new Date(Date.now() - 35 * 60 * 1000),
        updatedAt: new Date(Date.now() - 35 * 60 * 1000),
      },
    ]);

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.code).toBe("IDEMPOTENCY_PAYLOAD_MISMATCH");
    // CRITICO: la riga VOID non viene finalizzata come SALE.
    expect(result.documentId).toBeUndefined();
    expect(mockLogin).not.toHaveBeenCalled();
    expect(mockSubmitSale).not.toHaveBeenCalled();
    // La riga non deve essere flippata ad ACCEPTED.
    const updateSets = mockUpdateSet.mock.calls.map((c) => c[0].status);
    expect(updateSets).not.toContain("ACCEPTED");
  });

  it("PR #704: emit replay su SALE già VOID_ACCEPTED → ALREADY_VOIDED, status invariato", async () => {
    mockDocumentReturning.mockResolvedValue([]); // conflict
    // Retry at-least-once dell'emit su uno scontrino annullato nel frattempo:
    // adeTransactionId è valorizzato ma NON deve entrare in recovery/finalize.
    mockLimit.mockResolvedValueOnce([
      {
        id: "doc-voided",
        kind: "SALE",
        status: "VOID_ACCEPTED",
        adeTransactionId: "trx-old",
        adeProgressive: "prog-old",
        createdAt: new Date(Date.now() - 35 * 60 * 1000),
        updatedAt: new Date(Date.now() - 35 * 60 * 1000),
      },
    ]);

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.code).toBe("ALREADY_VOIDED");
    expect(result.documentId).toBeUndefined();
    // CRITICO: nessun finalize che riporterebbe la riga ad ACCEPTED.
    expect(mockSubmitSale).not.toHaveBeenCalled();
    const updateSets = mockUpdateSet.mock.calls.map((c) => c[0].status);
    expect(updateSets).not.toContain("ACCEPTED");
  });

  it("PR #704: finalizeSaleOnly su riga non finalizzabile (0 righe) → errore, mai falso successo", async () => {
    mockDocumentReturning.mockResolvedValue([]); // conflict
    // Stale PENDING con adeTransactionId → recoverStaleReceipt chiama
    // finalizeSaleOnly. Il guard kind/status non matcha nessuna riga (es. la
    // riga è stata annullata nel frattempo) → 0 righe aggiornate.
    mockLimit.mockResolvedValueOnce([
      {
        id: "doc-guarded",
        kind: "SALE",
        status: "PENDING",
        adeTransactionId: "tx-prev",
        adeProgressive: "prog-prev",
        createdAt: new Date(Date.now() - 35 * 60 * 1000),
        updatedAt: new Date(Date.now() - 35 * 60 * 1000),
      },
    ]);
    mockClaimReturning.mockResolvedValueOnce([]); // UPDATE finalize matcha 0 righe

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.error).toBeDefined();
    expect(result.documentId).toBeUndefined();
    expect(result.code).toBe("IDEMPOTENCY_PAYLOAD_MISMATCH");
    // submitSale non ri-chiamato (adeTransactionId presente → finalize-only).
    expect(mockSubmitSale).not.toHaveBeenCalled();
    const { logger } = await import("@/lib/logger");
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: "doc-guarded", critical: true }),
      expect.stringContaining("no finalizable SALE row"),
    );
  });

  it("idempotency: PENDING senza updatedAt è trattato come fresh (fail-safe)", async () => {
    mockDocumentReturning.mockResolvedValue([]);
    // updatedAt mancante/null → staleness non determinabile → fail-safe a
    // "fresh" (in-progress), mai recovery: non rischiamo un doppio submit su una
    // riga il cui stato temporale è ignoto.
    mockLimit.mockResolvedValueOnce([
      {
        id: "doc-bad",
        status: "PENDING",
        adeTransactionId: null,
        adeProgressive: null,
        createdAt: null,
        updatedAt: null,
      },
    ]);

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.code).toBe("PENDING_IN_PROGRESS");
    expect(mockLogin).not.toHaveBeenCalled();
  });

  it("aggiorna documento a REJECTED se AdE ritorna esito:false", async () => {
    const { logger } = await import("@/lib/logger");
    mockSubmitSale.mockResolvedValue({
      esito: false,
      idtrx: null,
      progressivo: null,
      errori: [{ codice: "EF0", descrizione: "Dati non validi" }],
    });

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.error).toContain(
      "portale Agenzia delle Entrate Fatture e Corrispettivi",
    );
    expect(result.error).toContain("Non dipende da te né da ScontrinoZero");
    expect(result.error).not.toContain("EF0");
    expect(result.error).not.toMatch(/codice/i);
    const setArg = mockUpdateSet.mock.calls[0][0];
    expect(setArg.status).toBe("REJECTED");
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        adeErrorCodes: ["EF0"],
        adeErrorDescriptions: ["Dati non validi"],
      }),
      "AdE rejected sale",
    );
    expect(logger.error).not.toHaveBeenCalledWith(
      expect.anything(),
      "AdE rejected sale",
    );
  });

  it("logga array vuoti se AdE ritorna esito:false senza errori array", async () => {
    const { logger } = await import("@/lib/logger");
    mockSubmitSale.mockResolvedValue({
      esito: false,
      idtrx: null,
      progressivo: null,
      // errori intentionally omitted: AdE può non includere il campo.
    });

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.error).toContain(
      "portale Agenzia delle Entrate Fatture e Corrispettivi",
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        adeErrorCodes: [],
        adeErrorDescriptions: [],
      }),
      "AdE rejected sale",
    );
  });

  it("sentinella #57: rifiuto AdE su quantità frazionaria → Sentry issue dedicata", async () => {
    const { logger } = await import("@/lib/logger");
    mockSubmitSale.mockResolvedValue({
      esito: false,
      idtrx: null,
      progressivo: null,
      errori: [{ codice: "EF0", descrizione: "Totale non coerente" }],
    });

    const fractionalInput: SubmitReceiptInput = {
      ...VALID_INPUT,
      lines: [
        {
          id: "line-1",
          description: "Prosciutto (0,5 kg)",
          quantity: 0.5,
          grossUnitPrice: 0.99,
          vatCode: "N2",
        },
      ],
    };

    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(fractionalInput, UI_ORIGIN);

    // Il rifiuto resta anche a warn (invariato), ma la quantità frazionaria
    // apre in più una Sentry issue con fingerprint stabile.
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        sentryFingerprint: ["emit-receipt", "fractional-qty-rejected"],
        adeErrorCodes: ["EF0"],
      }),
      "ade:fractional_qty_rejected",
    );
  });

  it("sentinella #57: rifiuto AdE su quantità intera NON apre issue frazionaria", async () => {
    const { logger } = await import("@/lib/logger");
    mockSubmitSale.mockResolvedValue({
      esito: false,
      idtrx: null,
      progressivo: null,
      errori: [{ codice: "EF0", descrizione: "Dati non validi" }],
    });

    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN); // quantity: 2 (intera)

    expect(logger.error).not.toHaveBeenCalledWith(
      expect.anything(),
      "ade:fractional_qty_rejected",
    );
  });

  it("sentinella #57: payload con totali incoerenti (vendita ≠ ammontare) → Sentry issue", async () => {
    const { logger } = await import("@/lib/logger");
    // Payload incoerente: ammontareComplessivo 0,99 ma vendita 1,00 (il bug #57).
    mockMapSaleToAdePayload.mockReturnValueOnce({
      mapped: true,
      documentoCommerciale: {
        ammontareComplessivo: "0.99000000",
        vendita: [{ tipo: "PC", importo: "1.00" }],
      },
    });

    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        sentryFingerprint: ["emit-receipt", "payload-total-mismatch"],
        critical: true,
      }),
      "ade:payload_total_mismatch",
    );
    // Non blocca: la submitSale è comunque avvenuta.
    expect(mockSubmitSale).toHaveBeenCalled();
  });

  it("sentinella #57: payload coerente (default) NON apre l'issue di mismatch", async () => {
    const { logger } = await import("@/lib/logger");

    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(logger.error).not.toHaveBeenCalledWith(
      expect.anything(),
      "ade:payload_total_mismatch",
    );
  });

  it("aggiorna documento a ERROR e ritorna errore se AdE login fallisce", async () => {
    mockLogin.mockRejectedValue(new Error("AdE login failed"));

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.error).toBeDefined();
    const setArg = mockUpdateSet.mock.calls[0][0];
    expect(setArg.status).toBe("ERROR");
  });

  it("ritorna messaggio dedicato 'portale AdE down' su 5xx invece del messaggio generico", async () => {
    const { AdePortalError } = await import("@/lib/ade/errors");
    mockLogin.mockRejectedValue(
      new AdePortalError(503, "wizardTemplate failed with status 503"),
    );

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.error).toContain(
      "portale Agenzia delle Entrate Fatture e Corrispettivi",
    );
    expect(result.error).toContain("non risponde al momento");
    expect(result.error).not.toContain("Riprova più tardi");
  });

  it("initLight 400 al login: ADE_UNAVAILABLE e la riga resta PENDING (SCONTRINOZERO-1F)", async () => {
    const { AdeHandshakeError } = await import("@/lib/ade/errors");
    mockLogin.mockRejectedValue(new AdeHandshakeError(400));

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.code).toBe("ADE_UNAVAILABLE");
    expect(mockSubmitSale).not.toHaveBeenCalled();
    expect(mockUpdateSet).not.toHaveBeenCalledWith(
      expect.objectContaining({ status: "ERROR" }),
    );
  });

  it("M3: AdE transient (AdePortalError 5xx) logga a warn invece di error (no Sentry noise)", async () => {
    const { AdePortalError } = await import("@/lib/ade/errors");
    mockSubmitSale.mockRejectedValue(
      new AdePortalError(503, "service unavailable"),
    );

    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    const { logger } = await import("@/lib/logger");
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ errorClass: "ade_transient" }),
      expect.stringContaining("transient failure"),
    );
    // logger.error PUÒ essere chiamato per altri eventi (es. "Failed to mark
    // document as ERROR"), ma NON per emitReceiptForBusiness failed.
    const errorCalls = (logger.error as ReturnType<typeof vi.fn>).mock.calls;
    const failedCalls = errorCalls.filter((c) =>
      String(c[1] ?? "").includes("emitReceiptForBusiness failed"),
    );
    expect(failedCalls).toHaveLength(0);
  });

  it("M3: AdeNetworkError logga a warn (transient)", async () => {
    const { AdeNetworkError } = await import("@/lib/ade/errors");
    mockSubmitSale.mockRejectedValue(new AdeNetworkError(new Error("ECONN")));

    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    const { logger } = await import("@/lib/logger");
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ errorClass: "ade_transient" }),
      expect.stringContaining("transient failure"),
    );
  });

  it("PR #668: AdE transient (AdePortalError 5xx) dopo submitSale NON marca ERROR (resta PENDING)", async () => {
    // AdE potrebbe aver già registrato il documento ma la risposta è andata in
    // timeout/5xx: marcare ERROR escluderebbe la riga dal partial unique index
    // e dalla riconciliazione pre-resubmit, rischiando una doppia emissione
    // fiscale. La riga resta PENDING e la stale-recovery riconcilia con AdE.
    const { AdePortalError } = await import("@/lib/ade/errors");
    mockSubmitSale.mockRejectedValue(
      new AdePortalError(503, "service unavailable"),
    );

    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    const updateSets = mockUpdateSet.mock.calls.map((c) => c[0].status);
    expect(updateSets).not.toContain("ERROR");
  });

  it("PR #668: AdeNetworkError dopo submitSale NON marca ERROR (resta PENDING)", async () => {
    const { AdeNetworkError } = await import("@/lib/ade/errors");
    mockSubmitSale.mockRejectedValue(new AdeNetworkError(new Error("ECONN")));

    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    const updateSets = mockUpdateSet.mock.calls.map((c) => c[0].status);
    expect(updateSets).not.toContain("ERROR");
  });

  it("PR #780: un fallimento transient è classificato ADE_UNAVAILABLE", async () => {
    // È il codice che sul canale API diventa un 503 ritentabile invece del 422
    // indistinto: senza classificazione il client non può sapere che ritentare
    // con la STESSA idempotencyKey è la mossa giusta.
    const { AdeNetworkError } = await import("@/lib/ade/errors");
    mockSubmitSale.mockRejectedValue(new AdeNetworkError(new Error("ECONN")));

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.code).toBe("ADE_UNAVAILABLE");
    expect(result.error).toBeTruthy();
  });

  it("un fallimento transient porta il documentId della riga rimasta PENDING", async () => {
    // È l'unico modo che ha un client API di ritrovare la riga se smette di
    // ritentare: senza id la vendita in sospeso è visibile solo dal banner
    // della web app, e su un'integrazione headless nessuno la guarda.
    const { AdeNetworkError } = await import("@/lib/ade/errors");
    mockSubmitSale.mockRejectedValue(new AdeNetworkError(new Error("ECONN")));

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.code).toBe("ADE_UNAVAILABLE");
    expect(result.documentId).toBe("doc-123");
  });

  it("un rifiuto funzionale NON porta documentId: la riga è chiusa in ERROR", async () => {
    // L'id significa "documento con esito ancora aperto, seguilo": darlo su un
    // esito definitivo inviterebbe a un polling che non cambierà mai risposta.
    mockSubmitSale.mockRejectedValue(new Error("documento non valido"));

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.documentId).toBeUndefined();
  });

  it("PR #780: un rifiuto funzionale AdE resta senza code (→ 422 ADE_REJECTED)", async () => {
    // Un errore permanente NON deve prendere il codice transient, altrimenti il
    // client entrerebbe in un loop di retry su un documento che l'AdE rifiuterà
    // sempre.
    mockSubmitSale.mockRejectedValue(new Error("documento non valido"));

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.code).toBeUndefined();
    expect(result.error).toBeTruthy();
  });

  it("PR #733: submitSale 200 non-JSON (AdeUnknownOutcomeError) NON marca ERROR (resta PENDING)", async () => {
    // Esito ignoto: la POST è stata consegnata con un 200, il documento può
    // essere già su AdE. Marcare ERROR aprirebbe alla doppia emissione fiscale;
    // la riga resta PENDING e la stale-recovery riconcilia via searchDocuments.
    const { AdeUnknownOutcomeError } = await import("@/lib/ade/errors");
    mockSubmitSale.mockRejectedValue(
      new AdeUnknownOutcomeError(200, "text/html; charset=UTF-8"),
    );

    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    const updateSets = mockUpdateSet.mock.calls.map((c) => c[0].status);
    expect(updateSets).not.toContain("ERROR");
  });

  it("R21: AdeAuthError (credenziali sbagliate) logga warn con errorClass ade_user_error (no Sentry noise)", async () => {
    // Credenziali Fisconline sbagliate sono input utente, non bug nostro:
    // logger.warn + errorClass ade_user_error -> niente issue Sentry.
    // Regola 21 di CLAUDE.md, fix di SCONTRINOZERO-7.
    const { AdeAuthError } = await import("@/lib/ade/errors");
    mockSubmitSale.mockRejectedValue(new AdeAuthError());

    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    const { logger } = await import("@/lib/logger");
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ errorClass: "ade_user_error" }),
      expect.stringContaining("emitReceiptForBusiness"),
    );
    expect(logger.error).not.toHaveBeenCalledWith(
      expect.objectContaining({ errorClass: "ade_failure" }),
      expect.stringContaining("emitReceiptForBusiness failed"),
    );
  });

  it("M3: errore non transient e non user (generic Error) resta a logger.error con sentryFingerprint per flow emit-receipt (R23)", async () => {
    mockSubmitSale.mockRejectedValue(new Error("unexpected boom"));

    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    const { logger } = await import("@/lib/logger");
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        errorClass: "ade_failure",
        flow: "emit-receipt",
        sentryFingerprint: ["emit-receipt", "ade_failure"],
      }),
      expect.stringContaining("emitReceiptForBusiness failed"),
    );
  });

  it("non chiama logout se AdE login fallisce (nessuna sessione aperta)", async () => {
    mockLogin.mockRejectedValue(new Error("AdE login failed"));

    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(mockLogout).not.toHaveBeenCalled();
  });

  it("usa ELECTRONIC come tipo pagamento per PE", async () => {
    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(
      {
        ...VALID_INPUT,
        paymentMethod: "PE",
      },
      UI_ORIGIN,
    );

    expect(mockMapSaleToAdePayload).toHaveBeenCalledWith(
      expect.objectContaining({
        payments: expect.arrayContaining([
          expect.objectContaining({ type: "ELECTRONIC" }),
        ]),
      }),
      expect.anything(),
    );
  });

  it("usa CASH come tipo pagamento per PC", async () => {
    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(mockMapSaleToAdePayload).toHaveBeenCalledWith(
      expect.objectContaining({
        payments: expect.arrayContaining([
          expect.objectContaining({ type: "CASH" }),
        ]),
      }),
      expect.anything(),
    );
  });

  it("trasmette ad AdE il totale per-riga (PR #605: AdE === PDF/pagina pubblica)", async () => {
    // 3 × (1.5 × 0.33): per-riga round(49.5)*3 = 150 cents → €1,50.
    // Il vecchio per-documento dava round(148.5) = 149 → €1,49, divergente dal
    // totale stampato su PDF/pagina pubblica (computeReceiptTotals, per-riga).
    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(
      {
        ...VALID_INPUT,
        lines: [
          { ...VALID_INPUT.lines[0], quantity: 1.5, grossUnitPrice: 0.33 },
          { ...VALID_INPUT.lines[0], quantity: 1.5, grossUnitPrice: 0.33 },
          { ...VALID_INPUT.lines[0], quantity: 1.5, grossUnitPrice: 0.33 },
        ],
      },
      UI_ORIGIN,
    );

    expect(mockMapSaleToAdePayload).toHaveBeenCalledWith(
      expect.objectContaining({
        payments: expect.arrayContaining([
          expect.objectContaining({ amount: 1.5 }),
        ]),
      }),
      expect.anything(),
    );
  });

  it("sconto di riga: lo passa al mapper come sconto DI RIGA e riduce il totale", async () => {
    // Lo sconto di riga riduce il corrispettivo (HAR.md voce #3a), quindi
    // scende anche l'importo del pagamento: 20,00 − 4,00 = 16,00.
    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(
      {
        ...VALID_INPUT,
        lines: [{ ...VALID_INPUT.lines[0], lineDiscount: 4 }],
      },
      UI_ORIGIN,
    );

    expect(mockMapSaleToAdePayload).toHaveBeenCalledWith(
      expect.objectContaining({
        // Il DTO porta lo sconto DELLA riga, non per unità: la quantità è 2,
        // e 4 resta 4 — non diventa 8.
        lines: [expect.objectContaining({ lineDiscount: 4 })],
        payments: [expect.objectContaining({ amount: 16 })],
      }),
      expect.anything(),
    );
  });

  it("sconto di riga e sconto a pagare insieme: si compongono senza sovrapporsi", async () => {
    // Il primo abbassa il corrispettivo a 16,00, il secondo toglie 1,00 da
    // ciò che si incassa: nel pagamento va 15,00.
    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(
      {
        ...VALID_INPUT,
        lines: [{ ...VALID_INPUT.lines[0], lineDiscount: 4 }],
        globalDiscount: 1,
      },
      UI_ORIGIN,
    );

    expect(mockMapSaleToAdePayload).toHaveBeenCalledWith(
      expect.objectContaining({
        globalDiscount: 1,
        payments: [expect.objectContaining({ amount: 15 })],
      }),
      expect.anything(),
    );
  });

  it("sconto a pagare: versa nel pagamento l'INCASSATO, non il corrispettivo", async () => {
    // Quadratura AdE (HAR.md voce #5):
    // `Σ vendita[].importo + scontoAbbuono = ammontareComplessivo`.
    // Il documento vale 20,00 (2 × 10,00) e resta di 20,00 — l'abbuono non
    // riduce il corrispettivo (voce #3b) — ma nello slot di pagamento va
    // 19,60, altrimenti il portale rifiuta l'invio per sbilancio.
    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(
      { ...VALID_INPUT, globalDiscount: 0.4 },
      UI_ORIGIN,
    );

    expect(mockMapSaleToAdePayload).toHaveBeenCalledWith(
      expect.objectContaining({
        globalDiscount: 0.4,
        payments: [expect.objectContaining({ type: "CASH", amount: 19.6 })],
      }),
      expect.anything(),
    );
  });

  it("sconto a pagare: sottrae in centesimi interi, non in float (regola 17)", async () => {
    // `19.99 - 0.1` in float è 19.889999999999997: trasmesso così, l'importo
    // non quadra col corrispettivo e l'invio salta su un documento fiscale.
    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(
      {
        ...VALID_INPUT,
        lines: [
          { ...VALID_INPUT.lines[0], quantity: 1, grossUnitPrice: 19.99 },
        ],
        globalDiscount: 0.1,
      },
      UI_ORIGIN,
    );

    expect(mockMapSaleToAdePayload).toHaveBeenCalledWith(
      expect.objectContaining({
        payments: [expect.objectContaining({ amount: 19.89 })],
      }),
      expect.anything(),
    );
  });

  it("senza sconto a pagare il payload resta identico a prima", async () => {
    // Regressione: `globalDiscount` assente deve produrre `0` e il pagamento
    // pieno, così nessuno scontrino senza abbuono cambia comportamento.
    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(mockMapSaleToAdePayload).toHaveBeenCalledWith(
      expect.objectContaining({
        globalDiscount: 0,
        payments: [expect.objectContaining({ amount: 20 })],
      }),
      expect.anything(),
    );
  });

  it("chiama logout anche se submitSale lancia un errore", async () => {
    mockSubmitSale.mockRejectedValue(new Error("network error"));

    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(mockLogout).toHaveBeenCalled();
  });

  it("chiama logout anche nel happy path", async () => {
    const { emitReceiptForBusiness } = await import("./receipt-service");
    await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(mockLogout).toHaveBeenCalled();
  });

  it("ritorna code DB_TIMEOUT se l'INSERT iniziale va in statement timeout", async () => {
    const timeoutErr = Object.assign(
      new Error("canceling statement due to statement timeout"),
      { code: "57014" },
    );
    mockTransaction.mockImplementationOnce(async () => {
      throw timeoutErr;
    });

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.code).toBe("DB_TIMEOUT");
    expect(result.error).toMatch(/sovracc/i);
    // L'AdE login NON deve essere stato chiamato: timeout PRE-AdE
    expect(mockLogin).not.toHaveBeenCalled();
  });

  it("recovery con adeTransactionId valorizzato finalizza senza richiamare submitSale", async () => {
    mockDocumentReturning.mockResolvedValue([]); // INSERT conflict
    mockLimit.mockResolvedValueOnce([
      {
        id: "doc-recovered",
        status: "PENDING",
        // submitSale era già successo nel precedente tentativo
        adeTransactionId: "prev-tx-id",
        adeProgressive: "prev-prog",
        createdAt: new Date(Date.now() - 35 * 60 * 1000),
        updatedAt: new Date(Date.now() - 35 * 60 * 1000),
      },
    ]);

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    // CRITICO: submitSale NON deve essere ri-chiamato (doppio doc fiscale)
    expect(mockLogin).not.toHaveBeenCalled();
    expect(mockSubmitSale).not.toHaveBeenCalled();
    // Result rispecchia l'AdE IDs già pre-esistenti, più il timestamp fiscale
    // letto dalla riga finalizzata: anche in recovery la stampa termica deve
    // avere la stessa data del PDF.
    expect(result).toEqual({
      documentId: "doc-recovered",
      adeTransactionId: "prev-tx-id",
      adeProgressive: "prev-prog",
      adeRegisteredAt: "2026-08-18T17:05:10.000Z",
    });
    // Nessun documento AdE riconciliato (questo ramo non interroga AdE): senza
    // istante autorevole la colonna non si tocca, resta il DEFAULT dell'INSERT.
    expect(mockUpdateSet).not.toHaveBeenCalledWith(
      expect.objectContaining({ adeRegisteredAt: expect.anything() }),
    );
  });

  it("submitSaleToAde catch: timeout DB durante UPDATE finale → DB_TIMEOUT senza marcare ERROR", async () => {
    // emit normale (no conflict): submitSale ha successo, ma l'UPDATE
    // ACCEPTED finale va in timeout esaurendo i retry
    const timeoutErr = Object.assign(new Error("timeout"), { code: "57014" });
    // L'UPDATE ad ACCEPTED concatena ora `.returning({ createdAt })` — serve
    // per stampare sulla carta la data del documento e non quella del client —
    // quindi il timeout va simulato sul ramo `.returning()`: rifiutare
    // direttamente `where()` darebbe un TypeError su `.returning` di undefined,
    // cioè un percorso d'errore diverso da quello sotto test.
    mockClaimReturning.mockRejectedValue(timeoutErr);

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.code).toBe("DB_TIMEOUT");
    // submitSale è stata chiamata (path fresh, no recovery)
    expect(mockSubmitSale).toHaveBeenCalled();
    // Non deve essere stato chiamato un UPDATE a ERROR
    // (il timeout outer ramo skippa la mark-ERROR per non rompere la stale recovery)
    const updateSets = mockUpdateSet.mock.calls.map((c) => c[0].status);
    expect(updateSets).not.toContain("ERROR");
  });

  it("finalizeSaleOnly ritorna DB_TIMEOUT se l'UPDATE finalize esaurisce i retry", async () => {
    mockDocumentReturning.mockResolvedValue([]); // INSERT conflict
    mockLimit.mockResolvedValueOnce([
      {
        id: "doc-stuck",
        kind: "SALE",
        status: "PENDING",
        adeTransactionId: "tx-prev",
        adeProgressive: "prog-prev",
        createdAt: new Date(Date.now() - 35 * 60 * 1000),
        updatedAt: new Date(Date.now() - 35 * 60 * 1000),
      },
    ]);
    // finalizeSaleOnly concatena `.returning()`: è quel ramo
    // (mockClaimReturning) a fallire in timeout.
    const timeoutErr = Object.assign(new Error("timeout"), { code: "57014" });
    mockClaimReturning.mockRejectedValue(timeoutErr);

    const { emitReceiptForBusiness } = await import("./receipt-service");
    const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

    expect(result.code).toBe("DB_TIMEOUT");
    // AdE ha già accettato e la riga non porta ancora gli id: è il caso in cui
    // ritrovare il documento conta di più.
    expect(result.documentId).toBe("doc-stuck");
    expect(mockSubmitSale).not.toHaveBeenCalled();
  });

  /**
   * Produzione, 10/11/2026: un login AdE rifiutato via Developer API lascia la
   * riga in ERROR, e il retry con la stessa idempotencyKey riceveva
   * PENDING_IN_PROGRESS per 30 minuti. Un rifiuto al login avviene prima di
   * qualunque trasmissione: la riga lo registra in `notTransmittedReason`, e il
   * replay riparte subito invece di aspettare la soglia stale.
   */
  describe("motivo di mancata trasmissione", () => {
    const FRESH = () => new Date(Date.now() - 10_000);
    const STALE = () => new Date(Date.now() - 35 * 60 * 1000);

    function errorSets(): Array<Record<string, unknown>> {
      return mockUpdateSet.mock.calls
        .map((c) => c[0] as Record<string, unknown>)
        .filter((set) => set.status === "ERROR");
    }

    function existingRow(fields: Record<string, unknown>): void {
      mockDocumentReturning.mockResolvedValue([]);
      mockLimit.mockResolvedValueOnce([
        {
          id: "doc-789",
          status: "ERROR",
          adeTransactionId: null,
          adeProgressive: null,
          createdAt: FRESH(),
          updatedAt: FRESH(),
          notTransmittedReason: null,
          ...fields,
        },
      ]);
    }

    it.each([
      ["credenziali rifiutate", "AdeAuthError", "ADE_AUTH_FAILED"],
      ["password scaduta", "AdePasswordExpiredError", "ADE_PASSWORD_EXPIRED"],
      ["utenza bloccata", "AdeAccountLockedError", "ADE_ACCOUNT_LOCKED"],
    ])(
      "primo tentativo, %s al login: ERROR con il codice dell'errore",
      async (_label, className, code) => {
        const errors = await import("@/lib/ade/errors");
        const ErrorClass = errors[className as keyof typeof errors] as new (
          message?: string,
        ) => Error;
        mockLogin.mockRejectedValue(new ErrorClass());

        const { emitReceiptForBusiness } = await import("./receipt-service");
        await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

        expect(mockSubmitSale).not.toHaveBeenCalled();
        expect(errorSets()).toEqual([
          expect.objectContaining({ notTransmittedReason: code }),
        ]);
      },
    );

    it("primo tentativo, riautenticazione CIE in volo: ERROR con ADE_REAUTH_REQUIRED", async () => {
      mockFetchAdePrerequisites.mockResolvedValue({
        method: "cie",
        cedentePrestatore: { built: true },
      });
      mockSubmitSale.mockRejectedValue(new AdeReauthRequiredError("cie"));

      const { emitReceiptForBusiness } = await import("./receipt-service");
      await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

      expect(errorSets()).toEqual([
        expect.objectContaining({
          notTransmittedReason: "ADE_REAUTH_REQUIRED",
        }),
      ]);
    });

    it("un errore che non è un rifiuto al login non dà certezze: motivo NULL", async () => {
      mockSubmitSale.mockRejectedValue(new Error("documento non valido"));

      const { emitReceiptForBusiness } = await import("./receipt-service");
      await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

      expect(errorSets()).toEqual([
        expect.objectContaining({ notTransmittedReason: null }),
      ]);
    });

    it("replay su ERROR fresco con motivo: recovery subito, claim che azzera il motivo, lookup e riemissione", async () => {
      existingRow({ notTransmittedReason: "ADE_AUTH_FAILED" });

      const { emitReceiptForBusiness } = await import("./receipt-service");
      const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

      expect(result.error).toBeUndefined();
      expect(result.documentId).toBe("doc-789");
      expect(mockUpdateSet).toHaveBeenCalledWith(
        expect.objectContaining({
          updatedAt: expect.any(Date),
          notTransmittedReason: null,
        }),
      );
      // Il lookup AdE prima di ritrasmettere resta: è la stessa recovery.
      expect(mockSearchDocuments).toHaveBeenCalled();
      expect(mockSubmitSale).toHaveBeenCalledOnce();
    });

    it("replay con motivo che fallisce di nuovo al login: il motivo torna sulla riga", async () => {
      existingRow({ notTransmittedReason: "ADE_AUTH_FAILED" });
      const { AdeAuthError } = await import("@/lib/ade/errors");
      mockLogin.mockRejectedValue(new AdeAuthError());

      const { emitReceiptForBusiness } = await import("./receipt-service");
      const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

      expect(result.code).not.toBe("PENDING_IN_PROGRESS");
      expect(result.error).toBeTruthy();
      expect(mockSubmitSale).not.toHaveBeenCalled();
      expect(errorSets()).toEqual([
        expect.objectContaining({ notTransmittedReason: "ADE_AUTH_FAILED" }),
      ]);
    });

    it("replay con motivo che perde il claim: PENDING_IN_PROGRESS, niente riemissione", async () => {
      existingRow({ notTransmittedReason: "ADE_AUTH_FAILED" });
      mockClaimReturning.mockResolvedValueOnce([]);

      const { emitReceiptForBusiness } = await import("./receipt-service");
      const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

      expect(result.code).toBe("PENDING_IN_PROGRESS");
      expect(mockLogin).not.toHaveBeenCalled();
      expect(mockSubmitSale).not.toHaveBeenCalled();
    });

    it("replay su ERROR fresco senza motivo (riga storica o esito ignoto): PENDING_IN_PROGRESS come prima", async () => {
      existingRow({ notTransmittedReason: null });

      const { emitReceiptForBusiness } = await import("./receipt-service");
      const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

      expect(result.code).toBe("PENDING_IN_PROGRESS");
      expect(mockLogin).not.toHaveBeenCalled();
    });

    it("un motivo su una riga PENDING non apre la recovery: vale solo su ERROR", async () => {
      existingRow({
        status: "PENDING",
        notTransmittedReason: "ADE_AUTH_FAILED",
      });

      const { emitReceiptForBusiness } = await import("./receipt-service");
      const result = await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

      expect(result.code).toBe("PENDING_IN_PROGRESS");
      expect(mockLogin).not.toHaveBeenCalled();
    });

    it("recovery stale di una riga senza motivo che fallisce al login: il motivo resta NULL", async () => {
      // La riga poteva avere un primo tentativo trasmesso: un login rifiutato
      // adesso non dice niente su quello, quindi niente scorciatoia al replay.
      existingRow({
        notTransmittedReason: null,
        createdAt: STALE(),
        updatedAt: STALE(),
      });
      const { AdeAuthError } = await import("@/lib/ade/errors");
      mockLogin.mockRejectedValue(new AdeAuthError());

      const { emitReceiptForBusiness } = await import("./receipt-service");
      await emitReceiptForBusiness(VALID_INPUT, UI_ORIGIN);

      expect(errorSets()).toEqual([
        expect.objectContaining({ notTransmittedReason: null }),
      ]);
    });
  });
});
