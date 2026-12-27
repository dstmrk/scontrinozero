import { describe, expect, it } from "vitest";
import type { ErrorEvent, EventHint } from "@sentry/nextjs";
import {
  clientBeforeSend,
  isBenignNotFoundProbeError,
  isBluetoothGattFailure,
  isBraveIosInjectedScriptError,
  isClientNetworkFailure,
  isExtensionTabNotFoundError,
  isForeignHostEvent,
  isHomeServerActionProbeError,
  isInAppBrowserBridgeError,
  isInjectedEvalCspViolation,
  isReactStreamingDomError,
  NEXT_CLIENT_COMPONENT_LOADING_SPAN,
} from "./sentry-filters";

/**
 * Evento con contesto request — è da `request.url` che si ricava l'host che
 * distingue la nostra produzione da un'istanza self-hosted.
 */
function makeRequestEvent(url: string): ErrorEvent {
  return {
    type: undefined,
    transaction: "/dashboard",
    request: { url },
  } as ErrorEvent;
}

function makeEvent(
  transaction: string | undefined,
  exceptionValue?: string,
): ErrorEvent {
  return {
    type: undefined,
    transaction,
    exception: exceptionValue
      ? { values: [{ type: "TypeError", value: exceptionValue }] }
      : undefined,
  } as ErrorEvent;
}

function makeStreamEvent(
  exceptionValue: string,
  functions: (string | undefined)[],
): ErrorEvent {
  return {
    type: undefined,
    transaction: "/dashboard",
    exception: {
      values: [
        {
          type: "TypeError",
          value: exceptionValue,
          stacktrace: { frames: functions.map((fn) => ({ function: fn })) },
        },
      ],
    },
  } as ErrorEvent;
}

describe("isHomeServerActionProbeError", () => {
  const message = "Invalid Server Actions request.";
  const hint: EventHint = { originalException: new Error(message) };

  it("scarta la sonda sulla home (SCONTRINOZERO-1D)", () => {
    expect(isHomeServerActionProbeError(makeEvent("POST /"), hint)).toBe(true);
  });

  it("legge il messaggio dall'exception dell'evento se manca originalException", () => {
    expect(isHomeServerActionProbeError(makeEvent("POST /", message))).toBe(
      true,
    );
  });

  it.each([
    "POST /login",
    "POST /onboarding",
    "POST /_not-found/page",
    undefined,
  ])(
    "non scarta lo stesso errore su %s (possibile proxy o host configurato male)",
    (transaction) => {
      expect(isHomeServerActionProbeError(makeEvent(transaction), hint)).toBe(
        false,
      );
    },
  );

  it.each([
    "Failed to find Server Action.",
    "Invalid Server Actions request. Altro",
    "",
  ])("non scarta un altro errore sulla home: %j", (other) => {
    expect(
      isHomeServerActionProbeError(makeEvent("POST /"), {
        originalException: new Error(other),
      }),
    ).toBe(false);
  });
});

describe("isBenignNotFoundProbeError", () => {
  // Un caso per issue: il messaggio esatto visto in Sentry.
  const probes = [
    ["SCONTRINOZERO-E", "Failed to parse body as FormData."],
    [
      "SCONTRINOZERO-T",
      "Failed to find Server Action. This request might be from an older or newer deployment.",
    ],
    [
      "SCONTRINOZERO-17",
      "Invariant: Expected RSC response, got text/plain. This is a bug in Next.js.",
    ],
  ] as const;

  describe.each(probes)("%s", (_issue, message) => {
    it("scarta l'errore sulla route not-found (sonda bot)", () => {
      const event = makeEvent("POST /_not-found/page");
      const hint: EventHint = { originalException: new Error(message) };

      expect(isBenignNotFoundProbeError(event, hint)).toBe(true);
    });

    it("legge il messaggio dall'exception dell'evento se manca originalException", () => {
      const event = makeEvent("POST /_not-found/page", message);

      expect(isBenignNotFoundProbeError(event)).toBe(true);
    });

    it("gestisce originalException stringa", () => {
      const event = makeEvent("POST /_not-found/page");

      expect(
        isBenignNotFoundProbeError(event, { originalException: message }),
      ).toBe(true);
    });

    it("non scarta lo stesso errore su una route reale (possibile bug o deploy skew)", () => {
      const event = makeEvent("POST /dashboard/receipts");
      const hint: EventHint = { originalException: new Error(message) };

      expect(isBenignNotFoundProbeError(event, hint)).toBe(false);
    });

    it("gestisce transaction mancante senza lanciare", () => {
      const event = makeEvent(undefined);
      const hint: EventHint = { originalException: new Error(message) };

      expect(isBenignNotFoundProbeError(event, hint)).toBe(false);
    });
  });

  it("non scarta altri errori sulla route not-found", () => {
    const event = makeEvent("POST /_not-found/page");
    const hint: EventHint = {
      originalException: new Error("Database connection refused"),
    };

    expect(isBenignNotFoundProbeError(event, hint)).toBe(false);
  });

  it("non scarta un altro invariant di Next sulla route not-found", () => {
    // Lo scope è il singolo invariant RSC visto nella sonda, non la famiglia:
    // un invariant diverso può essere un bug vero (nostro o di Next).
    const event = makeEvent("POST /_not-found/page");
    const hint: EventHint = {
      originalException: new Error(
        "Invariant: missing bailout reason. This is a bug in Next.js.",
      ),
    };

    expect(isBenignNotFoundProbeError(event, hint)).toBe(false);
  });

  it("non scarta eventi senza messaggio di errore", () => {
    const event = makeEvent("POST /_not-found/page");

    expect(isBenignNotFoundProbeError(event)).toBe(false);
  });
});

describe("isClientNetworkFailure", () => {
  it.each([
    {
      name: 'filtra "Load failed" da originalException Error (iOS/Safari)',
      transaction: "/login",
      originalException: new TypeError("Load failed"),
      expected: true,
    },
    {
      name: 'filtra "Failed to fetch" da originalException Error (Chrome/Firefox)',
      transaction: "/login",
      originalException: new TypeError("Failed to fetch"),
      expected: true,
    },
    {
      name: 'filtra la forma arricchita col suffisso host "Failed to fetch (<host>)" (issue SCONTRINOZERO-R, estensione browser)',
      transaction: "/help/credenziali-fisconline",
      originalException: new TypeError("Failed to fetch (safesearchinc.com)"),
      expected: true,
    },
    {
      name: 'filtra "Load failed (<host>)" arricchito dalla fetch-instrumentation',
      transaction: "/dashboard",
      exceptionValue: "Load failed (example.com)",
      expected: true,
    },
    {
      name: 'non filtra un messaggio che estende la base senza il suffisso " (" (es. "Failed to fetchX")',
      transaction: "/login",
      originalException: new TypeError("Failed to fetchX"),
      expected: false,
    },
    {
      name: "filtra quando il messaggio è in originalException stringa",
      transaction: "/login",
      originalException: "Load failed",
      expected: true,
    },
    {
      name: "filtra quando il messaggio è nell'exception dell'evento (senza hint)",
      transaction: "/login",
      exceptionValue: "Load failed",
      expected: true,
    },
    {
      name: 'non filtra "Network request failed" (messaggio non standard)',
      transaction: "/login",
      originalException: new TypeError("Network request failed"),
      expected: false,
    },
    {
      name: "non filtra errori applicativi diversi dai fallimenti di rete",
      transaction: "/login",
      originalException: new TypeError("Failed to parse body as FormData"),
      expected: false,
    },
    {
      name: "non filtra eventi senza messaggio di errore",
      transaction: "/login",
      expected: false,
    },
  ] as {
    name: string;
    transaction: string;
    exceptionValue?: string;
    originalException?: unknown;
    expected: boolean;
  }[])(
    "$name",
    ({ transaction, exceptionValue, originalException, expected }) => {
      const event = makeEvent(transaction, exceptionValue);
      const hint =
        originalException !== undefined
          ? ({ originalException } as EventHint)
          : undefined;

      expect(isClientNetworkFailure(event, hint)).toBe(expected);
    },
  );
});

describe("isReactStreamingDomError", () => {
  it("filtra la frase Safari `null is not an object` lanciata da $RS", () => {
    const event = makeStreamEvent(
      "null is not an object (evaluating 'b.parentNode')",
      ["global code", "$RS"],
    );

    expect(isReactStreamingDomError(event)).toBe(true);
  });

  it("filtra la frase Chrome `Cannot read properties of null` lanciata da $RC", () => {
    const event = makeStreamEvent(
      "Cannot read properties of null (reading 'parentNode')",
      ["$RC"],
    );

    expect(isReactStreamingDomError(event)).toBe(true);
  });

  it("legge il messaggio da originalException quando presente", () => {
    const event = makeStreamEvent("ignorato", ["$RS"]);
    const hint: EventHint = {
      originalException: new TypeError(
        "null is not an object (evaluating 'b.parentNode')",
      ),
    };

    expect(isReactStreamingDomError(event, hint)).toBe(true);
  });

  it("non filtra un bug applicativo reale su parentNode senza frame Fizz", () => {
    const event = makeStreamEvent(
      "null is not an object (evaluating 'el.parentNode')",
      ["global code", "MyComponent", "handleClick"],
    );

    expect(isReactStreamingDomError(event)).toBe(false);
  });

  it("non filtra un errore del runtime Fizz con messaggio non correlato", () => {
    const event = makeStreamEvent("something else broke", ["$RS"]);

    expect(isReactStreamingDomError(event)).toBe(false);
  });

  it("richiede sia `parentNode` sia `null` nel messaggio", () => {
    const event = makeStreamEvent(
      "Cannot read properties of undefined (reading 'parentNode')",
      ["$RS"],
    );

    expect(isReactStreamingDomError(event)).toBe(false);
  });

  it("gestisce eventi senza exception/frames senza lanciare", () => {
    const event = makeEvent(
      "/dashboard",
      "null is not an object (evaluating 'b.parentNode')",
    );

    expect(isReactStreamingDomError(event)).toBe(false);
  });

  it("gestisce frame con function undefined", () => {
    const event = makeStreamEvent(
      "null is not an object (evaluating 'b.parentNode')",
      [undefined, undefined],
    );

    expect(isReactStreamingDomError(event)).toBe(false);
  });
});

describe("isBluetoothGattFailure", () => {
  function makeGattEvent(type: string, value: string): ErrorEvent {
    return {
      type: undefined,
      transaction: "/cassa",
      exception: { values: [{ type, value }] },
    } as ErrorEvent;
  }

  it("filtra la scrittura GATT fallita su stampante spenta", () => {
    const event = makeGattEvent(
      "NetworkError",
      "GATT operation failed for unknown reason.",
    );

    expect(isBluetoothGattFailure(event)).toBe(true);
  });

  it("filtra la stampante uscita dal raggio Bluetooth", () => {
    const event = makeGattEvent(
      "NetworkError",
      "Bluetooth Device is no longer in range.",
    );

    expect(isBluetoothGattFailure(event)).toBe(true);
  });

  it("legge nome e messaggio dalla DOMException originale", () => {
    // Percorso reale: la rejection arriva dalla coda interna della libreria,
    // dove Sentry ha la DOMException in mano.
    const event = makeGattEvent("Error", "ignorato");
    const hint: EventHint = {
      originalException: new DOMException(
        "GATT Server is disconnected. Cannot perform GATT operations.",
        "NetworkError",
      ),
    };

    expect(isBluetoothGattFailure(event, hint)).toBe(true);
  });

  it("non filtra un NetworkError di altra origine", () => {
    const event = makeGattEvent("NetworkError", "A network error occurred.");

    expect(isBluetoothGattFailure(event)).toBe(false);
  });

  it("non filtra un errore applicativo che nomina il GATT", () => {
    const event = makeGattEvent("TypeError", "GATT descriptor is not a string");

    expect(isBluetoothGattFailure(event)).toBe(false);
  });

  it("gestisce eventi senza exception senza lanciare", () => {
    const event = makeEvent("/cassa");

    expect(isBluetoothGattFailure(event)).toBe(false);
  });
});

describe("isInAppBrowserBridgeError", () => {
  function makeBridgeEvent(value: string, filenames: string[]): ErrorEvent {
    return {
      type: undefined,
      transaction: "/guide/:slug",
      exception: {
        values: [
          {
            type: "Error",
            value,
            stacktrace: { frames: filenames.map((filename) => ({ filename })) },
          },
        ],
      },
    } as ErrorEvent;
  }

  it("filtra il bridge morto dell'in-app browser Facebook Android", () => {
    const event = makeBridgeEvent(
      "Error invoking postMessage: Java object is gone",
      ["app://navigation_performance_logger_android"],
    );

    expect(isInAppBrowserBridgeError(event)).toBe(true);
  });

  it("legge il messaggio da originalException quando presente", () => {
    const event = makeBridgeEvent("ignorato", [
      "app://navigation_performance_logger_android",
    ]);
    const hint: EventHint = {
      originalException: new Error(
        "Error invoking postMessage: Java object is gone",
      ),
    };

    expect(isInAppBrowserBridgeError(event, hint)).toBe(true);
  });

  it("non filtra lo stesso messaggio senza il frame dello script iniettato", () => {
    const event = makeBridgeEvent(
      "Error invoking postMessage: Java object is gone",
      ["app://main-bundle"],
    );

    expect(isInAppBrowserBridgeError(event)).toBe(false);
  });

  it("non filtra un altro errore dallo stesso script iniettato", () => {
    const event = makeBridgeEvent("Unrelated failure", [
      "app://navigation_performance_logger_android",
    ]);

    expect(isInAppBrowserBridgeError(event)).toBe(false);
  });

  it("gestisce eventi senza exception/frames senza lanciare", () => {
    const event = makeEvent("/guide/:slug");

    expect(isInAppBrowserBridgeError(event)).toBe(false);
  });
});

describe("isInjectedEvalCspViolation", () => {
  const CSP_EVAL_MESSAGE =
    "Evaluating a string as JavaScript violates the following Content Security Policy directive because 'unsafe-eval' is not an allowed source of script: script-src 'self' 'unsafe-inline'";

  function makeEvalEvent(
    type: string,
    value: string,
    filenames: (string | undefined)[],
  ): ErrorEvent {
    return {
      type: undefined,
      transaction: "/guide/:slug",
      exception: {
        values: [
          {
            type,
            value,
            stacktrace: { frames: filenames.map((filename) => ({ filename })) },
          },
        ],
      },
    } as ErrorEvent;
  }

  it("filtra l'eval iniettato da un'estensione (issue SCONTRINOZERO-14)", () => {
    const event = makeEvalEvent("EvalError", CSP_EVAL_MESSAGE, [
      "<anonymous>",
      "<anonymous>",
      "<anonymous>",
    ]);

    expect(isInjectedEvalCspViolation(event)).toBe(true);
  });

  it("legge tipo e messaggio da originalException quando presente", () => {
    const event = makeEvalEvent("Error", "ignorato", ["<anonymous>"]);
    const original = new Error(CSP_EVAL_MESSAGE);
    original.name = "EvalError";

    expect(
      isInjectedEvalCspViolation(event, { originalException: original }),
    ).toBe(true);
  });

  it("non filtra se un frame viene dal nostro bundle", () => {
    const event = makeEvalEvent("EvalError", CSP_EVAL_MESSAGE, [
      "<anonymous>",
      "https://scontrinozero.it/_next/static/chunks/abc123.js",
    ]);

    expect(isInjectedEvalCspViolation(event)).toBe(false);
  });

  it("non filtra un frame senza filename (origine non dimostrata)", () => {
    const event = makeEvalEvent("EvalError", CSP_EVAL_MESSAGE, [
      "<anonymous>",
      undefined,
    ]);

    expect(isInjectedEvalCspViolation(event)).toBe(false);
  });

  it("non filtra un EvalError senza stack", () => {
    const event = makeEvalEvent("EvalError", CSP_EVAL_MESSAGE, []);

    expect(isInjectedEvalCspViolation(event)).toBe(false);
  });

  it("non filtra un EvalError la cui exception non ha stacktrace", () => {
    const event = {
      type: undefined,
      exception: { values: [{ type: "EvalError", value: CSP_EVAL_MESSAGE }] },
    } as ErrorEvent;

    expect(isInjectedEvalCspViolation(event)).toBe(false);
  });

  it("non filtra un EvalError da originalException senza exception nell'evento", () => {
    const original = new Error(CSP_EVAL_MESSAGE);
    original.name = "EvalError";

    expect(
      isInjectedEvalCspViolation(makeEvent("/guide/:slug"), {
        originalException: original,
      }),
    ).toBe(false);
  });

  it("non filtra un EvalError che non riguarda la CSP", () => {
    const event = makeEvalEvent("EvalError", "eval is not supported", [
      "<anonymous>",
    ]);

    expect(isInjectedEvalCspViolation(event)).toBe(false);
  });

  it("non filtra un errore di altro tipo con lo stesso messaggio", () => {
    const event = makeEvalEvent("TypeError", CSP_EVAL_MESSAGE, ["<anonymous>"]);

    expect(isInjectedEvalCspViolation(event)).toBe(false);
  });

  it("gestisce eventi senza exception senza lanciare", () => {
    const event = makeEvent("/guide/:slug");

    expect(isInjectedEvalCspViolation(event)).toBe(false);
  });
});

describe("isBraveIosInjectedScriptError", () => {
  function makeBraveEvent(
    type: string,
    value: string,
    filenames?: string[],
  ): ErrorEvent {
    return {
      type: undefined,
      transaction: "/onboarding",
      exception: {
        values: [
          {
            type,
            value,
            ...(filenames && {
              stacktrace: {
                frames: filenames.map((filename) => ({
                  filename,
                  lineno: 1,
                  function: "global code",
                })),
              },
            }),
          },
        ],
      },
    } as ErrorEvent;
  }

  it.each([
    [
      "TypeError sul reader (issue SCONTRINOZERO-16)",
      "TypeError",
      "undefined is not an object (evaluating 'window.__firefox__.reader')",
    ],
    [
      "ReferenceError sull'oggetto assente (issue SCONTRINOZERO-15)",
      "ReferenceError",
      "Can't find variable: __firefox__",
    ],
  ])("filtra la %s", (_caso, type, value) => {
    const event = makeBraveEvent(type, value, [
      "https://app.scontrinozero.it/onboarding",
    ]);

    expect(isBraveIosInjectedScriptError(event)).toBe(true);
  });

  it("filtra anche senza stacktrace", () => {
    const event = makeBraveEvent(
      "ReferenceError",
      "Can't find variable: __firefox__",
    );

    expect(isBraveIosInjectedScriptError(event)).toBe(true);
  });

  it("legge il messaggio da originalException quando presente", () => {
    const event = makeBraveEvent("TypeError", "ignorato");
    const hint: EventHint = {
      originalException: new ReferenceError("Can't find variable: __firefox__"),
    };

    expect(isBraveIosInjectedScriptError(event, hint)).toBe(true);
  });

  it("non filtra se un frame viene dal nostro bundle", () => {
    const event = makeBraveEvent(
      "TypeError",
      "undefined is not an object (evaluating 'window.__firefox__.reader')",
      [
        "https://app.scontrinozero.it/onboarding",
        "https://app.scontrinozero.it/_next/static/chunks/abc123.js",
      ],
    );

    expect(isBraveIosInjectedScriptError(event)).toBe(false);
  });

  it.each([
    "Can't find variable: firefox",
    "undefined is not an object (evaluating 'window.reader')",
  ])("non filtra un messaggio simile ma diverso: %s", (value) => {
    const event = makeBraveEvent("ReferenceError", value);

    expect(isBraveIosInjectedScriptError(event)).toBe(false);
  });

  it("gestisce eventi senza exception senza lanciare", () => {
    expect(isBraveIosInjectedScriptError(makeEvent("/onboarding"))).toBe(false);
  });
});

describe("isExtensionTabNotFoundError", () => {
  const MESSAGE = "Invalid call to runtime.sendMessage(). Tab not found.";

  function makeExtensionEvent(value: string, filename?: string): ErrorEvent {
    return {
      type: undefined,
      transaction: "/guide/:slug",
      exception: {
        values: [
          {
            type: "Error",
            value,
            ...(filename && { stacktrace: { frames: [{ filename }] } }),
          },
        ],
      },
    } as ErrorEvent;
  }

  it("filtra l'evento senza stacktrace (issue SCONTRINOZERO-1G)", () => {
    expect(isExtensionTabNotFoundError(makeExtensionEvent(MESSAGE))).toBe(true);
  });

  it("filtra se lo stack è tutto dell'estensione", () => {
    const event = makeExtensionEvent(
      MESSAGE,
      "safari-web-extension://abc/content.js",
    );

    expect(isExtensionTabNotFoundError(event)).toBe(true);
  });

  it("non filtra se un frame viene dal nostro bundle", () => {
    const event = makeExtensionEvent(
      MESSAGE,
      "https://scontrinozero.it/_next/static/chunks/abc123.js",
    );

    expect(isExtensionTabNotFoundError(event)).toBe(false);
  });

  it.each([
    "Invalid call to runtime.sendMessage().",
    `Stampa fallita: ${MESSAGE}`,
    "Tab not found.",
  ])("non filtra un messaggio diverso: %s", (value) => {
    expect(isExtensionTabNotFoundError(makeExtensionEvent(value))).toBe(false);
  });

  it("gestisce eventi senza exception senza lanciare", () => {
    expect(isExtensionTabNotFoundError(makeEvent("/guide/:slug"))).toBe(false);
  });
});

describe("isForeignHostEvent", () => {
  it("riconosce l'host di un'istanza self-hosted (issue SCONTRINOZERO-11)", () => {
    const event = makeRequestEvent("https://scontrino.ettawalkup.it/register");

    expect(isForeignHostEvent(event)).toBe(true);
  });

  it.each([
    ["l'apex di produzione", "https://scontrinozero.it/prezzi"],
    ["un hostname in maiuscolo", "https://APP.SCONTRINOZERO.IT/dashboard"],
    ["un URL con porta esplicita", "https://app.scontrinozero.it:3000/"],
    ["un URL relativo, che non si può parsare", "/register"],
  ])("lascia passare %s", (_caso, url) => {
    expect(isForeignHostEvent(makeRequestEvent(url))).toBe(false);
  });

  it.each([
    "https://app.scontrinozero.it/dashboard",
    "https://sandbox.scontrinozero.it/login",
    "https://api.scontrinozero.it/v1/receipts",
    "https://app-dev.scontrinozero.it/dashboard",
    "https://www.scontrinozero.it/",
  ])("lascia passare il sottodominio %s", (url) => {
    expect(isForeignHostEvent(makeRequestEvent(url))).toBe(false);
  });

  it.each([
    "https://notscontrinozero.it/login",
    "https://evil-scontrinozero.it/login",
    "https://scontrinozero.it.evil.example/login",
  ])("non si fa ingannare dal suffisso simile %s", (url) => {
    expect(isForeignHostEvent(makeRequestEvent(url))).toBe(true);
  });

  it.each(["http://localhost:3000/dashboard", "http://127.0.0.1:3000/"])(
    "considera locale %s (dev con DSN in .env.local resta osservabile)",
    (url) => {
      expect(isForeignHostEvent(makeRequestEvent(url))).toBe(false);
    },
  );

  it("lascia passare un evento senza request (cron, errore al boot)", () => {
    const event = makeEvent("/dashboard");

    expect(isForeignHostEvent(event)).toBe(false);
  });

  it("lascia passare un evento con request ma senza url", () => {
    const event = { type: undefined, request: {} } as ErrorEvent;

    expect(isForeignHostEvent(event)).toBe(false);
  });
});

describe("clientBeforeSend", () => {
  it("scarta l'evento proveniente da un'istanza self-hosted (issue SCONTRINOZERO-11)", () => {
    const event = makeRequestEvent("https://scontrino.ettawalkup.it/login");

    expect(clientBeforeSend(event)).toBeNull();
  });

  it("lascia passare l'evento proveniente da un host di produzione", () => {
    const event = makeRequestEvent("https://app.scontrinozero.it/dashboard");

    expect(clientBeforeSend(event)).toBe(event);
  });

  it("scarta il fallimento di rete del browser (issue SCONTRINOZERO-J)", () => {
    const event = makeEvent("/login");
    const hint: EventHint = {
      originalException: new TypeError("Load failed"),
    };

    expect(clientBeforeSend(event, hint)).toBeNull();
  });

  it("scarta la fetch iniettata da un'estensione browser (issue SCONTRINOZERO-R/-V)", () => {
    const event = makeEvent("/guide/pos-rt-obbligo-2026");
    const hint: EventHint = {
      originalException: new TypeError("Failed to fetch (safesearchinc.com)"),
    };

    expect(clientBeforeSend(event, hint)).toBeNull();
  });

  it("scarta la race del runtime di streaming SSR (issue SCONTRINOZERO-K)", () => {
    const event = makeStreamEvent(
      "null is not an object (evaluating 'b.parentNode')",
      ["$RS"],
    );

    expect(clientBeforeSend(event)).toBeNull();
  });

  it("scarta la scrittura GATT fallita verso la stampante termica", () => {
    const event = {
      type: undefined,
      transaction: "/cassa",
      exception: {
        values: [
          {
            type: "NetworkError",
            value: "GATT operation failed for unknown reason.",
          },
        ],
      },
    } as ErrorEvent;

    expect(clientBeforeSend(event)).toBeNull();
  });

  it("scarta il bridge morto dell'in-app browser Facebook Android (issue SCONTRINOZERO-10)", () => {
    const event = {
      type: undefined,
      transaction: "/guide/:slug",
      exception: {
        values: [
          {
            type: "Error",
            value: "Error invoking postMessage: Java object is gone",
            stacktrace: {
              frames: [
                { filename: "app://navigation_performance_logger_android" },
              ],
            },
          },
        ],
      },
    } as ErrorEvent;

    expect(clientBeforeSend(event)).toBeNull();
  });

  it("scarta l'eval iniettato bloccato dalla CSP (issue SCONTRINOZERO-14)", () => {
    const event = {
      type: undefined,
      transaction: "/guide/:slug",
      exception: {
        values: [
          {
            type: "EvalError",
            value:
              "Evaluating a string as JavaScript violates the following Content Security Policy directive because 'unsafe-eval' is not an allowed source of script",
            stacktrace: { frames: [{ filename: "<anonymous>" }] },
          },
        ],
      },
    } as ErrorEvent;

    expect(clientBeforeSend(event)).toBeNull();
  });

  it("scarta lo script iniettato da Brave su iOS (issue SCONTRINOZERO-15/-16)", () => {
    const event = makeEvent("/onboarding");
    const hint: EventHint = {
      originalException: new TypeError(
        "undefined is not an object (evaluating 'window.__firefox__.reader')",
      ),
    };

    expect(clientBeforeSend(event, hint)).toBeNull();
  });

  it("scarta l'estensione Safari che scrive a una tab chiusa (issue SCONTRINOZERO-1G)", () => {
    const event = makeEvent("/guide/:slug");
    const hint: EventHint = {
      originalException: new Error(
        "Invalid call to runtime.sendMessage(). Tab not found.",
      ),
    };

    expect(clientBeforeSend(event, hint)).toBeNull();
  });

  it("lascia passare un errore applicativo reale", () => {
    const event = makeEvent("/dashboard/cassa");
    const hint: EventHint = {
      originalException: new TypeError("Cannot read properties of undefined"),
    };

    expect(clientBeforeSend(event, hint)).toBe(event);
  });

  it("lascia passare un evento senza messaggio d'errore", () => {
    const event = makeEvent("/dashboard");

    expect(clientBeforeSend(event)).toBe(event);
  });
});

describe("NEXT_CLIENT_COMPONENT_LOADING_SPAN", () => {
  it("riconosce lo span NextNodeServer.clientComponentLoading", () => {
    expect(
      NEXT_CLIENT_COMPONENT_LOADING_SPAN.test(
        "NextNodeServer.clientComponentLoading",
      ),
    ).toBe(true);
  });

  it("lascia passare lo span di una pagina reale", () => {
    expect(NEXT_CLIENT_COMPONENT_LOADING_SPAN.test("GET /login")).toBe(false);
  });

  it("lascia passare uno span senza nome", () => {
    expect(NEXT_CLIENT_COMPONENT_LOADING_SPAN.test("")).toBe(false);
  });

  it("non matcha per sottostringa: il confronto e' esatto", () => {
    expect(
      NEXT_CLIENT_COMPONENT_LOADING_SPAN.test(
        "GET /NextNodeServer.clientComponentLoading",
      ),
    ).toBe(false);
    expect(
      NEXT_CLIENT_COMPONENT_LOADING_SPAN.test(
        "NextNodeServer.clientComponentLoading.extra",
      ),
    ).toBe(false);
  });

  it("non matcha un carattere qualsiasi al posto del punto", () => {
    expect(
      NEXT_CLIENT_COMPONENT_LOADING_SPAN.test(
        "NextNodeServerXclientComponentLoading",
      ),
    ).toBe(false);
  });
});
