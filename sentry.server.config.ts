import * as Sentry from "@sentry/nextjs";
import {
  isBenignNotFoundProbeError,
  isForeignHostEvent,
  isHomeServerActionProbeError,
  NEXT_CLIENT_COMPONENT_LOADING_SPAN,
  SENTRY_DATA_COLLECTION,
} from "@/lib/sentry-filters";
import { getAppRelease } from "@/lib/version";

Sentry.init({
  // `SENTRY_DSN`, NON `NEXT_PUBLIC_SENTRY_DSN`: senza il prefisso pubblico la
  // variabile e' letta a RUNTIME dal `.env` del container, non inlineata nel
  // bundle al build. E' la differenza che conta per l'immagine pubblica su
  // GHCR: verificato buildando con un valore sentinella, un
  // `NEXT_PUBLIC_SENTRY_DSN` finisce come letterale sia in
  // `.next/static/chunks/*` (client) sia in `.next/standalone/.next/server/
  // chunks/*` (server) — quindi ogni istanza self-hosted ereditava il nostro
  // DSN e riportava qui senza aver configurato nulla (issue SCONTRINOZERO-11;
  // come riconoscere un evento non nostro → skill `sentry-hygiene`).
  // Con `SENTRY_DSN` chi non la imposta ha la telemetria server
  // spenta, che e' il default corretto per un self-host.
  dsn: process.env.SENTRY_DSN,
  // Tagga Issue e Sentry Logs col commit in esecuzione (scontrinozero@<ver>+<sha>).
  release: getAppRelease(),
  tracesSampleRate: 0.1,
  enabled: !!process.env.SENTRY_DSN,
  // Né body delle richieste né IP del client negli eventi: per una server
  // action il body sono gli argomenti in chiaro, credenziali comprese (vedi
  // la costante).
  dataCollection: SENTRY_DATA_COLLECTION,
  // Log drain: drena i pino logs (info e superiori) verso Sentry Logs, cosi'
  // gli errori non-eccezione e il flusso applicativo sono interrogabili senza
  // entrare nel container via SSH. L'integrazione legge l'output POST-redazione
  // (canale diagnostico pino_asJson): i REDACT_PATHS di src/lib/logger.ts
  // (ip, codiceFiscale, token, cookie, ...) restano censurati anche qui.
  // `error.levels` e' lasciato vuoto (default): gli errori restano catturati
  // come Issue dall'hook in logger.ts, evitando una doppia cattura.
  // Da @sentry/nextjs 11 non c'e' piu' `enableLogs`: i log partono quando
  // un'integrazione li emette, quindi il drain lo accende pinoIntegration.
  integrations: [
    Sentry.pinoIntegration({
      log: { levels: ["info", "warn", "error", "fatal"] },
    }),
  ],
  beforeSend(event, hint) {
    // Istanza self-hosted che riporta nel nostro progetto: il DSN e' bakato
    // nell'immagine pubblica, quindi ci arrivano gli errori (e gli ID utente,
    // regola 22) di deployment altrui (issue SCONTRINOZERO-11)
    if (isForeignHostEvent(event)) {
      return null;
    }
    // Bot e scanner che fanno POST alla route not-found (issue
    // SCONTRINOZERO-E, SCONTRINOZERO-T, SCONTRINOZERO-17)
    if (isBenignNotFoundProbeError(event, hint)) {
      return null;
    }
    // Bot che simula una Server Action sulla home con Origin estraneo
    // (issue SCONTRINOZERO-1D)
    if (isHomeServerActionProbeError(event, hint)) {
      return null;
    }
    return event;
  },
  // Artefatto dell'instrumentation Next.js: durata scollegata dalla richiesta
  // ospite (7 giorni: p95 723 s, max 33 min, 65 ore sommate — il 99,8% della
  // durata totale del progetto). Senza questo filtro il grafico p95 della
  // digest settimanale misura solo lui, e una regressione vera su una route
  // reale resta due ordini di grandezza piu' in basso, invisibile.
  // `ignoreSpans` e non `beforeSendTransaction`: da @sentry/nextjs 11, con il
  // default `traceLifecycle: 'stream'`, il secondo non viene piu' chiamato.
  ignoreSpans: [NEXT_CLIENT_COMPONENT_LOADING_SPAN],
});
