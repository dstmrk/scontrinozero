import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";
import { parseTrustedHostnameEnv } from "./src/lib/hostname-env";
import { buildSecurityHeaders } from "./src/lib/security-headers";

// Il service worker NON è più costruito da un plugin qui: `withSerwistInit` è
// un plugin webpack e Next 16 builda con Turbopack, quindi non girava e il SW
// non veniva emesso senza rompere il build (PR #790). Ora è uno step di
// build a sé — `serwist.config.mjs` + `serwist build`, incatenato allo script
// `build` di package.json e verificato da scripts/check-service-worker.mjs.

const nextConfig: NextConfig = {
  output: "standalone",
  // pdfkit uses __dirname to locate its bundled AFM font files at runtime.
  // Turbopack/webpack rewrites __dirname to "/ROOT", breaking the path resolution.
  // Marking pdfkit as an external package preserves the original Node.js module
  // resolution and keeps __dirname pointing to the actual node_modules location.
  serverExternalPackages: ["pdfkit"],
  // Loader ESM con cui Sentry 11 registra gli span dei diagnostics channel
  // (postgres compreso) via `Module.register()` su Node < 24.13. È caricato
  // per path a runtime, quindi il file tracing copia `hook.js` ma non i suoi
  // import `./vendored/...`: senza questa riga il loader fallisce e Sentry
  // degrada a un warning nei log del container (v1.9.0). Il gate è
  // scripts/check-sentry-runtime-injection.mjs, incatenato a `npm run build`.
  outputFileTracingIncludes: {
    "/*": [
      "./node_modules/@sentry/server-runtime-injection/build/esm/**",
      // Da 11.9.0 il loader importa anche `@sentry/core` e
      // `@sentry/server-utils/orchestrion/config` (e questi a cascata
      // `@sentry/conventions`): il file tracing non li vede perché il
      // loader è caricato per path.
      // Da 11.27 la condition `node` dei due pacchetti punta a `esm-flat`.
      "./node_modules/@sentry/core/build/esm-flat/**",
      "./node_modules/@sentry/server-utils/build/esm-flat/**",
      "./node_modules/@sentry/conventions/dist/**",
    ],
  },
  // `@point-of-sale/webbluetooth-receipt-printer@2` dichiara negli `exports`
  // la SOLA condition "browser". Il bundle client la risolve, ma il pass
  // "Client Component SSR" — che pre-renderizza i client component in Node —
  // usa le condition node/import e fallisce con module-not-found, facendo
  // saltare l'intero build. L'alias punta al dist ESM, lo stesso file che il
  // browser riceverebbe: in SSR il modulo non viene mai eseguito (l'import è
  // dinamico dentro un handler), serve solo che risolva.
  turbopack: {
    resolveAlias: {
      "@point-of-sale/webbluetooth-receipt-printer":
        "./node_modules/@point-of-sale/webbluetooth-receipt-printer/dist/webbluetooth-receipt-printer.esm.js",
    },
  },
  experimental: {
    optimizePackageImports: ["lucide-react"],
  },
  async rewrites() {
    // Requests arriving at the API subdomain (api[-sandbox].scontrinozero.it) come in
    // as /v1/... — rewrite to /api/v1/... where the actual route handlers live.
    return [
      {
        source: "/v1/:path*",
        destination: "/api/v1/:path*",
      },
    ];
  },
  async redirects() {
    // `/` su dominio app → `/dashboard`. Lo stesso branch esiste in
    // src/proxy.ts:hostnameRedirect ma in Next.js 16 la landing marketing
    // (src/app/(marketing)/page.tsx) è prerenderizzata in build e servita
    // dal Full Route Cache PRIMA che il proxy venga invocato (verificato in
    // prod v1.3.2: GET https://app.scontrinozero.it/ → 200 con header
    // `x-nextjs-prerender: 1` + `x-nextjs-cache: HIT`, niente 307).
    // `redirects()` è valutato a livello routing, prima della FRC → scatta.
    //
    // Priorità host: APP_HOSTNAME (runtime override, sandbox/self-host) →
    // NEXT_PUBLIC_APP_HOSTNAME (baked al build) → default. Coerente con
    // auth-actions.ts, trusted-app-url.ts, marketing-to-app-href.ts.
    const appHostnameEnv =
      process.env.APP_HOSTNAME === undefined
        ? "NEXT_PUBLIC_APP_HOSTNAME"
        : "APP_HOSTNAME";
    const appHostname = parseTrustedHostnameEnv(
      appHostnameEnv,
      "app.scontrinozero.it",
    );
    return [
      {
        source: "/",
        has: [{ type: "host", value: appHostname }],
        destination: "/dashboard",
        permanent: false,
      },
      {
        // `/confronto` è una pagina singola, senza sotto-rotte: qualunque
        // `/confronto/<qualcosa>` è un 404 (es. backlink esterni o URL indovinati,
        // come `/confronto/fatture-in-cloud` segnalato da Search Console). Lo
        // consolidiamo con un 308 sulla pagina canonica per non disperdere link
        // equity. `:path+` richiede almeno un segmento → non tocca `/confronto`.
        source: "/confronto/:path+",
        destination: "/confronto",
        permanent: true,
      },
    ];
  },
  async headers() {
    // Baseline security headers applied to every response.
    //
    // CSP è in modalità enforce in production (B14 chiuso in v1.2.10) e in
    // Report-Only in dev/test per non bloccare l'HMR di Next.js e il React
    // error overlay (entrambi usano `eval()`). Lo storico del rollout
    // Report-Only → enforce è documentato in `src/lib/csp.ts`.
    // La logica della lista header è in `src/lib/security-headers.ts` per
    // permettere unit test diretti.
    const securityHeaders = buildSecurityHeaders({
      nodeEnv: process.env.NODE_ENV,
    });

    return [
      {
        // Apply baseline security headers to every response.
        source: "/:path*",
        headers: securityHeaders,
      },
      {
        // Developer API — open CORS (Bearer auth only, no cookies).
        // Resta qui e non in `src/proxy.ts`: `/api/v1` è fuori dal matcher del
        // proxy, quindi le due regole CORS non si sovrappongono mai. La CORS
        // delle API interne (ristretta all'origin dell'app) la applica invece
        // il proxy, che a runtime vede `APP_HOSTNAME` (PR #904).
        source: "/api/v1/:path*",
        headers: [
          { key: "Access-Control-Allow-Origin", value: "*" },
          { key: "Access-Control-Allow-Methods", value: "GET, POST, OPTIONS" },
          {
            key: "Access-Control-Allow-Headers",
            value: "Content-Type, Authorization",
          },
        ],
      },
      {
        // Incoming /v1/* requests (from the API subdomain, before rewrite) also need
        // open CORS — Next.js header rules match the original path, not the rewritten one.
        source: "/v1/:path*",
        headers: [
          { key: "Access-Control-Allow-Origin", value: "*" },
          { key: "Access-Control-Allow-Methods", value: "GET, POST, OPTIONS" },
          {
            key: "Access-Control-Allow-Headers",
            value: "Content-Type, Authorization",
          },
        ],
      },
    ];
  },
};

export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  silent: !process.env.CI,
  tunnelRoute: "/monitoring",
});
