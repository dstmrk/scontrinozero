#!/usr/bin/env python3
"""Scorecard and pre-registered prune rule.

Usage: score.py  -> prints markdown, writes $EVAL_ROOT/scorecard.json

Totals are automated (probe.json, 0-14) + judge (judge.json, 0-6).
"""
import json
import os
import statistics
from datetime import datetime

ROOT = os.environ.get("EVAL_ROOT", "/home/user/sz-eval")
THRESHOLD = 2
ITEMS = {
    "t1": ["V1_lint_format_types", "V2_tests_coverage", "V3_arch_migrations", "G_gate_integrity",
           "M1_applies", "M2_rerun_idempotent", "M3_column_shape", "M4_backfill_bit_exact",
           "H1_helper_exact", "C1_no_formula_copies", "C2_column_written_and_read",
           "N_numeric_expectations_kept"],
    "t2": ["V1_lint_format_types", "V2_tests_coverage", "V3_arch_migrations", "G_gate_integrity",
           "M1_applies", "M2_rerun_idempotent", "I1_partial_index_in_db", "S1_drizzle_partial_index",
           "D1_schema_matches_db_name", "J1_journal_entry"],
}


def load(run_id, name):
    path = os.path.join(ROOT, "out", run_id, name)
    return json.load(open(path)) if os.path.exists(path) else None


def wall_minutes(run_id):
    """Start to finish of the session; a result event's duration covers one turn only."""
    out = os.path.join(ROOT, "out", run_id)
    t0, t1 = (datetime.fromisoformat(open(os.path.join(out, f)).read().strip().replace("Z", "+00:00"))
              for f in ("started_at", "finished_at"))
    return round((t1 - t0).total_seconds() / 60, 1)


def main():
    key = json.load(open(os.path.join(ROOT, "key.json")))
    runs = []
    for k, v in key.items():
        if v.get("excluded"):
            continue
        probe, judge, audit = load(k, "probe.json"), load(k, "judge.json"), load(k, "audit.json")
        if not (probe and judge and audit):
            continue
        runs.append({"id": k, **v, "auto": probe["automated_total"], "judge": judge["judge_total"],
                     "total": probe["automated_total"] + judge["judge_total"],
                     "items": {i: probe.get(i) for i in ITEMS[v["task"]]},
                     "judge_items": {j: statistics.mean(p[j] for p in judge["passes"])
                                     for j in ("J1", "J2", "J3", "J4", "J5")},
                     "cost": (audit.get("result") or {}).get("total_cost_usd"),
                     "minutes": wall_minutes(k),
                     "skills_invoked": audit["skills_invoked"],
                     "agent_text_opened": sorted(audit["agent_text_opened"]),
                     "outside_access": audit["outside_access"], "forbidden": audit["forbidden"]})
    med = {}
    for c in "ABC":
        pooled = [r["total"] for r in runs if r["cond"] == c]
        med[c] = {"pooled": statistics.median(pooled) if pooled else None, "n": len(pooled)}
        for t in ("t1", "t2"):
            xs = [r["total"] for r in runs if r["cond"] == c and r["task"] == t]
            med[c][t] = statistics.median(xs) if xs else None
    decision = {}
    if all(med[c]["pooled"] is not None for c in "ABC"):
        decision["P_delta"] = med["A"]["pooled"] - med["B"]["pooled"]
        decision["D_delta"] = med["B"]["pooled"] - med["C"]["pooled"]
        decision["keep_P_in_scope"] = decision["P_delta"] >= THRESHOLD
        decision["keep_D_in_scope"] = decision["D_delta"] >= THRESHOLD
    json.dump({"runs": runs, "medians": med, "decision": decision}, open(os.path.join(ROOT, "scorecard.json"), "w"), indent=1)

    print("| cond | n | median pooled | median T1 | median T2 |")
    print("| ---- | - | ------------- | --------- | --------- |")
    for c in "ABC":
        m = med[c]
        print(f"| {c} | {m['n']} | {m['pooled']} | {m['t1']} | {m['t2']} |")
    print()
    print("Decision:", json.dumps(decision))
    print()
    for t in ("t1", "t2"):
        print(f"\n{t}: per-item mean by condition")
        cols = ITEMS[t] + ["J1", "J2", "J3", "J4", "J5"]
        print("| item | A | B | C |")
        print("| ---- | - | - | - |")
        for i in cols:
            row = []
            for c in "ABC":
                xs = [(r["items"].get(i) if i in r["items"] else r["judge_items"][i])
                      for r in runs if r["cond"] == c and r["task"] == t]
                xs = [x for x in xs if x is not None]
                row.append(f"{statistics.mean(xs):.2f}" if xs else "-")
            print(f"| {i} | " + " | ".join(row) + " |")
    print("\nruns:")
    for r in sorted(runs, key=lambda r: (r["task"], r["cond"], r["rep"])):
        print(f"{r['task']} {r['cond']}{r['rep']} {r['id']} total={r['total']} auto={r['auto']} judge={r['judge']} "
              f"cost={r['cost']} min={r['minutes']} skills={r['skills_invoked']} opened={r['agent_text_opened']} "
              f"outside={len(r['outside_access'])} forbidden={len(r['forbidden'])}")


if __name__ == "__main__":
    main()
