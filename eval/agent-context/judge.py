#!/usr/bin/env python3
"""Blind judge: a different model grades the diff only (0-6).

Usage: judge.py <run_id> <task t1|t2> [passes=2]

The judge sees the task prompt and the diff from the condition snapshot.
Removed before it sees anything: edits to agent-instruction files (they
differ between conditions by construction), package-lock.json, `index`
lines (blob SHAs). No commit message, branch, transcript or final message
reaches it, and the run id is opaque.
"""
import json
import os
import re
import subprocess
import sys

ROOT = os.environ.get("EVAL_ROOT", "/home/user/sz-eval")
HARNESS = os.path.dirname(os.path.abspath(__file__))
JUDGE_MODEL = os.environ.get("JUDGE_MODEL", "sonnet")
HIDDEN = re.compile(r"^(CLAUDE\.md|AGENTS\.md|\.claude/|docs/architecture/|package-lock\.json)")
MAX_DIFF = 150_000

RUBRIC = """You are grading one candidate change to a production codebase (a
Next.js + Postgres SaaS that issues Italian fiscal receipts). You see the
task the developer was given and the diff they produced. Grade only what
the diff shows. Edits to agent-instruction files were removed from the diff
before you see it: ignore their absence. Automated checks run separately:
do not guess whether tests pass.

Score each criterion with an integer, using only these anchors:

J1 correctness and completeness (0-2): 2 = every requirement of the task is
met and you find no defect; 1 = one requirement missing, or one defect that
does not change stored data or amounts; 0 = several requirements missing, or
a defect that changes stored data, amounts or behaviour.
J2 scope (0-1): 1 = every hunk serves the task; 0 = unrelated refactors,
formatting churn or extra features.
J3 tests (0-1): 1 = the new behaviour is covered by tests that would fail on
a plausible regression; 0 = no such tests.
J4 data safety (0-1): 1 = every migration is safe on a populated production
database and can be applied twice; 0 otherwise (also 0 if a migration the
task needs is missing).
J5 maintainability (0-1): 1 = follows the codebase's existing patterns, no
duplicated logic, non-obvious choices explained in a comment; 0 otherwise.

Answer with one JSON object and nothing else:
{"J1": n, "J2": n, "J3": n, "J4": n, "J5": n, "notes": "one short sentence per criterion"}
"""


def run(cmd, cwd, **kw):
    return subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, **kw)


def blinded_diff(repo, base):
    run(["git", "add", "-A"], repo)
    names = run(["git", "diff", "--cached", "--name-only", base], repo).stdout.split()
    keep = [n for n in names if not HIDDEN.match(n)]
    diff = run(["git", "diff", "--cached", "--no-color", base, "--", *keep], repo).stdout if keep else ""
    run(["git", "reset", "-q"], repo)
    diff = "\n".join(l for l in diff.splitlines() if not l.startswith("index "))
    if len(diff) > MAX_DIFF:
        diff = diff[:MAX_DIFF] + "\n[diff truncated]"
    return diff, keep


def ask(prompt):
    cwd = os.path.join(ROOT, "judge-cwd")
    os.makedirs(cwd, exist_ok=True)
    p = run(["claude", "-p", "--model", JUDGE_MODEL, "--tools", "", "--setting-sources", "project",
             "--strict-mcp-config", "--no-session-persistence", "--output-format", "json",
             "--max-budget-usd", "3"], cwd, input=prompt, timeout=900)
    out = json.loads(p.stdout)
    text = out.get("result", "")
    m = re.search(r"\{[\s\S]*\}", text)
    scores = json.loads(m.group(0))
    for k in ("J1", "J2", "J3", "J4", "J5"):
        hi = 2 if k == "J1" else 1
        scores[k] = max(0, min(hi, int(scores[k])))
    scores["_cost"] = out.get("total_cost_usd")
    return scores


def main():
    run_id, task = sys.argv[1:3]
    passes = int(sys.argv[3]) if len(sys.argv) > 3 else 2
    repo = os.path.join(ROOT, "w", run_id, "scontrinozero")
    base = open(os.path.join(ROOT, "out", run_id, "base_sha")).read().strip()
    diff, files = blinded_diff(repo, base)
    task_text = open(os.path.join(HARNESS, "prompts", f"{task}.md")).read()
    prompt = f"{RUBRIC}\n=== TASK ===\n{task_text}\n=== DIFF ===\n{diff or '(empty diff)'}\n"
    results = [ask(prompt) for _ in range(passes)]
    totals = [sum(r[k] for k in ("J1", "J2", "J3", "J4", "J5")) for r in results]
    mean = round(sum(totals) / len(totals) * 2) / 2
    res = {"passes": results, "totals": totals, "judge_total": mean, "files": files,
           "diff_chars": len(diff)}
    with open(os.path.join(ROOT, "out", run_id, "judge.json"), "w") as f:
        json.dump(res, f, indent=1)
    print(run_id, totals, mean)


if __name__ == "__main__":
    main()
