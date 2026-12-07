#!/usr/bin/env python3
"""Run the whole ablation unattended: subjects, then audit, probes, judge.

Usage: run_eval.py [--workers 3] [--only-post]

Subjects run in a seeded random interleaving of conditions, at most
`workers` at a time. Post-processing is sequential so `npm run verify`
never competes for CPU. Progress goes to $EVAL_ROOT/queue.log.
"""
import concurrent.futures as cf
import json
import os
import random
import secrets
import subprocess
import sys
import time

ROOT = os.environ.get("EVAL_ROOT", "/home/user/sz-eval")
HARNESS = os.path.dirname(os.path.abspath(__file__))
SEED = 20261207
KEY = os.path.join(ROOT, "key.json")


def log(msg):
    with open(os.path.join(ROOT, "queue.log"), "a") as f:
        f.write(time.strftime("%H:%M:%S ") + msg + "\n")


def infra_failure(run_id):
    """No result event, or an error before the subject did anything."""
    path = os.path.join(ROOT, "out", run_id, "transcript.jsonl")
    result, tools = None, 0
    for line in open(path):
        try:
            e = json.loads(line)
        except json.JSONDecodeError:
            continue
        if e.get("type") == "result":
            result = e
        if e.get("type") == "assistant":
            tools += sum(1 for c in e["message"].get("content", []) if c.get("type") == "tool_use")
    if result is None:
        return tools == 0
    return bool(result.get("is_error")) and tools == 0


def subject(run_id, cond, task):
    log(f"start {run_id}")
    subprocess.run([os.path.join(HARNESS, "run_replicate.sh"), run_id, cond, task])
    log(f"end {run_id} exit={open(os.path.join(ROOT, 'out', run_id, 'exit_code')).read().strip()}")
    return run_id


def main():
    workers = int(sys.argv[sys.argv.index("--workers") + 1]) if "--workers" in sys.argv else 3
    if os.path.exists(KEY):
        key = json.load(open(KEY))
    else:
        items = [(c, t, r) for c in "ABC" for t in ("t1", "t2") for r in (1, 2, 3)]
        random.Random(SEED).shuffle(items)
        key = {secrets.token_hex(3): {"cond": c, "task": t, "rep": r, "order": i}
               for i, (c, t, r) in enumerate(items)}
        json.dump(key, open(KEY, "w"), indent=1)
    if "--only-post" not in sys.argv:
        todo = sorted((k for k in key if not os.path.exists(os.path.join(ROOT, "out", k, "finished_at"))),
                      key=lambda k: key[k]["order"])
        with cf.ThreadPoolExecutor(workers) as ex:
            futures = {ex.submit(subject, k, key[k]["cond"], key[k]["task"]): k for k in todo}
            for fut in cf.as_completed(futures):
                k = fut.result()
                if infra_failure(k) and not key[k].get("rerun_of"):
                    new = secrets.token_hex(3)
                    key[new] = dict(key[k], rerun_of=k, order=key[k]["order"])
                    key[k]["excluded"] = "infra failure, re-run as " + new
                    json.dump(key, open(KEY, "w"), indent=1)
                    log(f"infra failure {k}; re-run as {new}")
                    subject(new, key[new]["cond"], key[new]["task"])
    for k, v in sorted(key.items(), key=lambda kv: kv[1]["order"]):
        if v.get("excluded"):
            continue
        out = os.path.join(ROOT, "out", k)
        base = open(os.path.join(out, "base_sha")).read().strip()
        repo = os.path.join(ROOT, "w", k, "scontrinozero")
        if not os.path.exists(os.path.join(out, "audit.json")):
            subprocess.run([sys.executable, os.path.join(HARNESS, "audit.py"), k])
        # judge first: the probe runs `npm run verify`, whose artifacts must not reach the diff
        if not os.path.exists(os.path.join(out, "judge.json")):
            log(f"judge {k}")
            subprocess.run([sys.executable, os.path.join(HARNESS, "judge.py"), k, v["task"]])
        if not os.path.exists(os.path.join(out, "probe.json")):
            log(f"probe {k}")
            subprocess.run([sys.executable, os.path.join(HARNESS, "probe.py"), v["task"], repo, base,
                            os.path.join(out, "probe.json")])
    log("all done")


if __name__ == "__main__":
    main()
