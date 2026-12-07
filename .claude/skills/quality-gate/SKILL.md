---
name: quality-gate
description: Use when a gate fails and the cause is not obvious: per-file coverage and its exclusions, Gitleaks false positives on API-key placeholders (allowlist by shape in .gitleaks.toml, never fingerprints), CodeQL language setup, or an opaque CI failure (ask the user for file and line instead of guessing).
---

# quality-gate

## Coverage

Il gate è per file (80% delle righe di ogni sorgente di `src/`), non per
righe nuove: una modifica scoperta in un file grande che resta sopra soglia
passa, e solo il test scritto prima la copre. Quasi sempre la risposta a un
file sotto soglia è il test che manca. Un file senza logica testabile va
nell'`exclude` di `vitest.config.ts` con il motivo in riga; se un `page.tsx`
ha logica, la logica va in un file accanto con la sua suite.

## Gitleaks: allowlist per forma, fingerprint solo come ultima spiaggia

**UUID di esempio nei doc API.** Anche un `"idempotencyKey": "<uuid>"` scatta
`generic-api-key` se la UUID ha entropia alta (`7c9e6679-7425-…`,
`d4e5f6a7-b8c9-…`, PR #1017). Negli esempi usa UUID a bassa entropia come
quelle già presenti (`550e8400-e29b-41d4-a716-44665544000N`). Verifica in
locale con lo stesso binario della CI (gitleaks 8.24.3, release GitHub):
`gitleaks git --log-opts="origin/main..HEAD" --config .gitleaks.toml`. La
CI scansiona **ogni commit** della PR: correggere in un commit successivo non
basta, il commit con la UUID va riscritto (sul tuo branch: squash e
`--force-with-lease`, tanto il merge è in squash).

I placeholder di chiavi API negli esempi curl (`szk_live_XXXX`,
`Authorization: Bearer …`) triggerano `curl-auth-header` e `generic-api-key`.
Sono falsi positivi, ma **non si chiudono con un fingerprint**.

⚠️ **Un fingerprint è `<sha>:<file>:<regola>:<riga>`, quindi è legato al
commit.** Il repo mergia in **squash**: il commit che la PR ha scansionato non
è quello che finisce in `main`, e la fingerprint aggiunta durante la PR nasce
già morta. Il falso positivo torna al primo scan che riporta quella riga in un
range di scansione. Lo stesso placeholder si era accumulato sotto **sette sha diversi** in
`.gitleaksignore`: ogni riga era la cicatrice di un giro.

**La forma corretta è un allowlist in `.gitleaks.toml`**, che non dipende da
nessuno sha:

```toml
[extend]
useDefault = true   # senza questo il file SOSTITUISCE le regole: scan no-op

[allowlist]
regexes = ['''^szk_(live|mgmt)_X+$''']
```

Si allowlista la **forma del segreto**, mai il path. Una regex che descrive un
placeholder impossibile (prefisso + sole X, contro 48 caratteri casuali di una
chiave vera) non spegne niente: una chiave vera nello stesso identico file
continua a far fallire lo scan. Un allowlist per path spegne invece _ogni_
regola su quei file.

**Vincoli misurati su gitleaks 8.24.3** (la versione che `gitleaks-action` v3
scarica di default — vive in `dist/index.js` della action, non nel nostro
`ci.yml`):

- solo `[allowlist]` **singolare** e globale viene letto. `[[allowlists]]`
  plurale e `targetRules` sono ignorati **in silenzio**: il config si carica,
  l'allowlist non esiste;
- `matchCondition = "AND"` è anch'esso ignorato: `paths` e `regexes` restano
  in **OR**, quindi non si può restringere una regex a un path;
- `paths` è matchato sul path **assoluto**: `^DEVELOPER\.md$` non matcha mai,
  serve `DEVELOPER\.md$`;
- il config viene scoperto da solo (`.gitleaks.toml` nella root dello scan):
  la action non passa `--config` e non legge `GITLEAKS_CONFIG`;
- `.gitleaksignore` accetta righe di commento con `#`.

Il fingerprint resta legittimo solo dove una regex non separa il falso positivo
dal vero — fixture di test, chiavi pubbliche di script — ed è lì che va
scritto perché non esiste alternativa, non per pigrizia.

**Verifica in locale prima di pushare**, che è l'unico modo di sapere se un
allowlist funziona davvero su questa versione:

```bash
curl -sSL -o gl.tar.gz \
  https://github.com/gitleaks/gitleaks/releases/download/v8.24.3/gitleaks_8.24.3_linux_x64.tar.gz
tar xzf gl.tar.gz gitleaks
./gitleaks detect --no-git --source . --redact --exit-code 0 --report-format json --report-path /tmp/gl.json
```

Due asserzioni, non una: il falso positivo sparisce **e** un segreto dalla
forma reale, incollato nello stesso file, viene ancora trovato. La seconda è
quella che distingue un allowlist da una regola spenta.

---

## CodeQL: Swift fuori dal default setup, di proposito

Lo Swift del repo è template Capacitor e l'autobuild non installa
`mobile/node_modules/`, da cui dipende il `Package.swift`. Si riapre quando
entra Swift nostro, con un advanced setup che fa `npm ci` in `mobile/` prima
di `xcodebuild`.

## Debug di CI failure opachi

Prima leggi quello che puoi leggere: log del job (`get_job_logs`) e
annotazioni del check run (`get_check_run`). Se la causa di un CI fail
(Gitleaks, CodeQL, ecc.) resta **non visibile** nel diff PR e nei log,
**chiedi all'utente** l'info specifica (es. "quale riga segnala CodeQL?")
invece di tentare blind fix, e intanto porti avanti la parte del lavoro che
non dipende dalla risposta. Tentativi a casaccio sprecano CI cycles e
oscurano la root cause. Una domanda mirata = risposta in secondi;
trial-and-error random = ore.
