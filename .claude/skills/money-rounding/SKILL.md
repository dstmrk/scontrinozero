---
name: money-rounding
description: Use when touching money: receipt totals, rounding, the amount sent to AdE, PDF and print totals, analytics revenue, or any sort before slice/topN. Canon: round(grossUnitPrice*quantity*100) per line, summed as integer cents, never per-document rounding; helpers in src/lib/receipts/receipt-totals.ts; a stable secondary sort key before topN.
---

# money-rounding — strategia canonica per gli importi monetari

## La regola in una riga

**Per-riga in cents**: `round(grossUnitPrice * quantity * 100)` per ogni riga,
sommato come **interi**. Mai arrotondare per documento (somma float poi un solo
`round`). Mai una seconda strategia "locale" in un modulo nuovo: la strategia
canonica è una sola, ovunque.

## Helper

Le funzioni canoniche e il loro gemello SQL stanno in
`src/lib/receipts/receipt-totals.ts`: leggi l'header del file prima di
scriverne una. `src/lib/receipts/line-gross-formula.contract.test.ts` rifiuta
una copia della formula fuori da lì.

## Ordini deterministici prima di slice/topN

Ogni `sort` che precede uno `slice`/topN deve avere una **chiave secondaria
stabile** (es. descrizione normalizzata) oltre alla metrica primaria: ordinare
sui soli `revenueCents` rende l'output non deterministico sui pareggi (test
flaky e ranking che "ballano" tra render).

```ts
rows.sort(
  (a, b) =>
    b.revenueCents - a.revenueCents ||
    a.normalizedDescription.localeCompare(b.normalizedDescription),
);
```

## Nota TDD

Il test giusto asserisce la **grandezza user-facing** (il totale mostrato /
trasmesso), non il trasformatore intermedio: un test verde che codifica la
strategia sbagliata è peggio di nessun test (vedi la trappola gemella sulle
date derivate nella skill `stripe-webhooks`, sezione referral).
