#!/usr/bin/env python3
"""Run the whole ablation unattended: subjects, then audit, judge, probes.

Usage: run_eval.py [--workers 2] [--only-post]

Subjects run in a seeded random interleaving of conditions, at most
`workers` at a time. A subject starts only if the account's five-hour
quota can hold it next to the ones in flight; otherwise the queue waits
for the reset. A session cut by the account limit is discarded and its
slot re-run under a new id. Post-processing is sequential so `npm run
verify` never competes for CPU. Progress goes to $EVAL_ROOT/queue.log.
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
# Five-hour utilization one subject used on the first runs (T1 ~0.16-0.18).
EXPECTED = {"t1": 0.20, "t2": 0.04}
CEILING = 0.90  # headroom for the orchestrating session
WEEKLY_STOP = 0.75  # never take the account's week past this


def log(msg):
    with open(os.path.join(ROOT, "queue.log"), "a") as f:
        f.write(time.strftime("%H:%M:%S ") + msg + "\n")


def save(key):
    json.dump(key, open(KEY, "w"), indent=1)


def events(run_id):
    path = os.path.join(ROOT, "out", run_id, "transcript.jsonl")
    if not os.path.exists(path):
        return
    for line in open(path):
        try:
            yield json.loads(line)
        except json.JSONDecodeError:
            continue


def usage_limited(run_id):
    return any(e.get("type") == "result" and e.get("api_error") == "usage_limit_reached"
               for e in events(run_id))


def infra_failure(run_id):
    """No result event, or an error before the subject did anything."""
    result, tools = None, 0
    for e in events(run_id):
        if e.get("type") == "result":
            result = e
        if e.get("type") == "assistant":
            tools += sum(1 for c in e["message"].get("content", []) if c.get("type") == "tool_use")
    if result is None:
        return tools == 0
    return bool(result.get("is_error")) and tools == 0


def quota():
    """(five-hour utilization, its reset epoch, seven-day utilization) from a one-turn call."""
    cwd = os.path.join(ROOT, "judge-cwd")
    os.makedirs(cwd, exist_ok=True)
    p = subprocess.run(["claude", "-p", "--model", "haiku", "--tools", "", "--setting-sources", "project",
                        "--strict-mcp-config", "--no-session-persistence", "--output-format", "stream-json",
                        "--verbose", "--max-turns", "1"], cwd=cwd, input="Reply with: ok",
                       capture_output=True, text=True, timeout=300)
    for line in p.stdout.splitlines():
        try:
            e = json.loads(line)
        except json.JSONDecodeError:
            continue
        if e.get("type") == "rate_limit_event":
            w = e["rate_limit_info"]["unifiedWindows"]
            return w["five_hour"]["utilization"], w["five_hour"]["resetsAt"], w["seven_day"]["utilization"]
    return 1.0, time.time() + 900, None


def wait_for_reset(reset):
    until = max(reset + 120, time.time() + 60)
    log(f"wait until {time.strftime('%H:%M', time.gmtime(until))} UTC for the five-hour reset")
    time.sleep(until - time.time())


def requeue(key, k, reason):
    new = secrets.token_hex(3)
    key[new] = {f: key[k][f] for f in ("cond", "task", "rep", "order")}
    key[new]["rerun_of"] = k
    key[k]["excluded"] = f"{reason}, re-run as {new}"
    save(key)
    log(f"{reason} {k}; re-run as {new}")
    return new


def active_slots(key):
    """One live run id per (cond, task, rep); cut or missing slots get a fresh id."""
    todo = []
    for k in [k for k, v in key.items() if not v.get("excluded")]:
        done = os.path.exists(os.path.join(ROOT, "out", k, "finished_at"))
        if done and usage_limited(k):
            todo.append(requeue(key, k, "usage limit"))
        elif not done:
            todo.append(k)
    return sorted(todo, key=lambda k: key[k]["order"])


def subject(run_id, cond, task):
    log(f"start {run_id}")
    subprocess.run([os.path.join(HARNESS, "run_replicate.sh"), run_id, cond, task])
    log(f"end {run_id} exit={open(os.path.join(ROOT, 'out', run_id, 'exit_code')).read().strip()}")
    return run_id


def run_subjects(key, workers):
    pending = active_slots(key)
    running = {}
    refused_at = 0.0  # last time the quota could not hold the next subject
    with cf.ThreadPoolExecutor(workers) as ex:
        while pending or running:
            for fut in [f for f in running if f.done()]:
                k = running.pop(fut)
                refused_at = 0.0
                if usage_limited(k):
                    pending.insert(0, requeue(key, k, "usage limit"))
                elif infra_failure(k) and not key[k].get("rerun_of"):
                    pending.insert(0, requeue(key, k, "infra failure"))
            if pending and len(running) < workers and time.time() - refused_at > 600:
                util, reset, week = quota()
                if week is not None and week >= WEEKLY_STOP:
                    log(f"weekly utilization {week}: stopping before {pending[0]}")
                    break
                need = sum(EXPECTED[key[k]["task"]] for k in running.values()) + EXPECTED[key[pending[0]]["task"]]
                if util + need <= CEILING:
                    k = pending.pop(0)
                    log(f"quota {util:.2f} week {week}; launching {k}")
                    running[ex.submit(subject, k, key[k]["cond"], key[k]["task"])] = k
                    time.sleep(20)
                    continue
                if not running:
                    wait_for_reset(reset)
                    continue
                refused_at = time.time()
            time.sleep(30)


def post_process(key):
    for k, v in sorted(key.items(), key=lambda kv: kv[1]["order"]):
        out = os.path.join(ROOT, "out", k)
        if v.get("excluded") or not os.path.exists(os.path.join(out, "finished_at")):
            continue
        base = open(os.path.join(out, "base_sha")).read().strip()
        repo = os.path.join(ROOT, "w", k, "scontrinozero")
        if not os.path.exists(os.path.join(out, "audit.json")):
            subprocess.run([sys.executable, os.path.join(HARNESS, "audit.py"), k])
        # judge first: the probe runs `npm run verify`, whose artifacts must not reach the diff
        if not os.path.exists(os.path.join(out, "judge.json")):
            util, reset, _ = quota()
            if util > CEILING:
                wait_for_reset(reset)
            log(f"judge {k}")
            subprocess.run([sys.executable, os.path.join(HARNESS, "judge.py"), k, v["task"]])
        if not os.path.exists(os.path.join(out, "probe.json")):
            log(f"probe {k}")
            subprocess.run([sys.executable, os.path.join(HARNESS, "probe.py"), v["task"], repo, base,
                            os.path.join(out, "probe.json")])


def main():
    workers = int(sys.argv[sys.argv.index("--workers") + 1]) if "--workers" in sys.argv else 2
    if os.path.exists(KEY):
        key = json.load(open(KEY))
    else:
        items = [(c, t, r) for c in "ABC" for t in ("t1", "t2") for r in (1, 2, 3)]
        random.Random(SEED).shuffle(items)
        key = {secrets.token_hex(3): {"cond": c, "task": t, "rep": r, "order": i}
               for i, (c, t, r) in enumerate(items)}
        save(key)
    if "--only-post" not in sys.argv:
        run_subjects(key, workers)
    post_process(key)
    log("all done")


if __name__ == "__main__":
    main()
