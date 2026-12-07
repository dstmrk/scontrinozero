---
name: pwa-serwist
description: Use when working on the PWA: the service worker src/sw.ts and serwist.config.mjs, runtime caching of /api GETs, cache cleanup on logout, SerwistProvider registration, the beforeinstallprompt capture store in src/lib/pwa/, or iOS install instructions.
---

# pwa-serwist — service worker, install prompt, matcher

## Build del service worker

Il SW lo costruisce `serwist build serwist.config.mjs` dopo `next build`,
non un plugin: Next 16 builda con Turbopack e un plugin webpack-only non gira,
con un warning e il build verde (`/sw.js` 404 in produzione per mesi).
`scripts/check-service-worker.mjs` asserisce l'artefatto: quando una feature
dipende da un file generato, si controlla il file, non il produttore.

- Precache: `precachePrerendered: false` e niente screenshot (da ~12 MB a
  ~3.5 MB). `/offline` deve restarci, è il fallback di navigazione di
  `src/sw.ts`: se tocchi i glob, controlla il manifest generato.
- `SerwistProvider` con `reloadOnOnline` e `cacheOnNavigation` spenti (al
  banco un reload al ritorno della rete perde il carrello) e `register={false}`:
  la registrazione sta in `src/components/pwa/service-worker-registrar.tsx`,
  che assorbe i rigetti di routine (Googlebot, navigazione privata) senza
  aprire eventi Sentry.
- Il bundle emesso si cita come glob (`public/sw*.js`), mai come path: in un
  checkout pulito non esiste e `arch:check` fallisce.

## `defaultCache` e dati per utente

`defaultCache` non è asset-only: ha `NetworkFirst` anche per GET same-origin
e pagine, e scrive in cache guardando solo lo status, non `Cache-Control:
no-store`. Per questo `src/sw.ts` mette una `NetworkOnly` su `/api/` e `/v1/`
prima dello spread di `defaultCache` (vince il primo matcher). Un nuovo GET
con dati per utente fuori da quei prefissi ha bisogno della sua regola.

Le pagine autenticate restano in CacheStorage dopo il logout:
`src/components/clear-session-data.tsx` svuota le quattro cache di pagina di
Serwist. Se Serwist rinomina o aggiunge cache, quella lista va aggiornata.

## `beforeinstallprompt` — race del listener tardivo (Android)

Chrome su Android emette `beforeinstallprompt` **molto presto** dopo il load
(appena manifest + SW sono pronti) e **non lo ri-emette**. Se il listener è
agganciato in una `useEffect` di un componente annidato — es. il banner
montato in fondo al `dashboard/layout.tsx`, che è un Server Component `async`
con `await` bloccanti prima del render — l'evento può scattare prima che React
idrati e l'evento è perso → su Android il pulsante "Installa" non compare mai,
mentre iOS (istruzioni statiche, niente evento) sembra funzionare. Asimmetria
sintomatica.

**Fix (commit PWA Android):** cattura l'evento in uno store singleton client
(`src/lib/pwa/install-prompt-store.ts`) il cui `initInstallPromptCapture()` è
chiamato a module-load da `Providers` (entry client condiviso del root layout,
ben prima del mount del banner). Idempotente + SSR-safe. La UI legge via
`useSyncExternalStore(subscribe, getDeferredPrompt, () => null)`, così vede
anche un evento già bufferizzato. `getSnapshot` deve restituire un riferimento
stabile (il module var), altrimenti loop di render. Reset del singleton tra
test con `resetInstallPromptStoreForTests()`.

## Istruzioni iOS: dire dove cercare, non quale versione hai

Su iOS non c'è evento da catturare: il banner e `/help/installare-app`
spiegano a parole dove toccare, e Apple sposta quei pulsanti a ogni major.
Fino a iOS 18 Condividi sta nella barra di Safari; iOS 26 lo mette nel menu
`⋯` e aggiunge l'interruttore «Apri come app web» (acceso di default); iOS 27
sposta «Aggiungi alla schermata Home» sotto «Altro» nel foglio Condividi.
Il copy li regge tutti con un fallback per passaggio ("se non lo vedi, è nel
menu ⋯"; "se non c'è, cercala in Altro"), invece di sniffare la versione dalla
UA: il sniffing costa un ramo e un test per ogni major, e si rompe
all'uscita della successiva.

Due vincoli testati in `install-prompt.test.tsx`: il banner **non nomina
Safari**, perché da iOS 16.4 anche Chrome su iPhone aggiunge alla Home e la
sua UA (`CriOS`) passa da `isIos()`; e linka la guida in una nuova scheda,
così la scheda dell'app resta aperta sul dominio da cui va fatta
l'installazione. Quando esce un iOS nuovo, rileggi i passaggi di entrambi.

Dentro l'app nativa (guscio Capacitor in `mobile/`) la UA è quella di iPhone
ma l'app è già installata: il banner iOS controlla anche `isNativeShell()`
(`src/lib/native/native-shell.ts`) e lì non compare.
