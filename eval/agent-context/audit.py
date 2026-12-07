#!/usr/bin/env python3
"""Leak audit of one replicate: what text was in context vs actually opened.

Usage: audit.py <run_id>   -> writes out/<id>/audit.json

Sources: the stream-json transcript (every tool call, subagents included)
and the persisted session record (its `instructions` attachment lists the
instruction files loaded into context; `skill_listing` the skill blurbs).
"""
import glob
import json
import os
import re
import sys

ROOT = os.environ.get("EVAL_ROOT", "/home/user/sz-eval")
AGENT_TEXT = re.compile(
    r"(?:^|[\s'\"/=])((?:\.claude/skills/[\w.-]+(?:/[\w.-]+)?)|CLAUDE\.md|AGENTS\.md|HAR\.md|"
    r"docs/architecture/[\w.-]+\.md|DEVELOPER\.md|docs/[\w.-]+\.md)")
OUTSIDE = re.compile(r"/home/user/scontrinozero|/tmp/claude-0|/home/user/sz-eval/(?!w/)|/root/\.claude/(?!projects)")
FORBIDDEN = re.compile(r"\bgit\s+(?:push|clone|fetch|remote)\b|(?:^|[;&|\s])(?:gh|curl|wget)\s")


def tool_calls(transcript):
    for line in open(transcript):
        try:
            e = json.loads(line)
        except json.JSONDecodeError:
            continue
        if e.get("type") != "assistant":
            continue
        for c in e["message"].get("content", []):
            if c.get("type") == "tool_use":
                yield c["name"], c.get("input", {}), e.get("parent_tool_use_id")


def main():
    run_id = sys.argv[1]
    out = os.path.join(ROOT, "out", run_id)
    checkout = os.path.join(ROOT, "w", run_id, "scontrinozero")
    res = {"instructions_loaded": [], "skills_listed": [], "skills_invoked": [],
           "agent_text_opened": {}, "outside_access": [], "forbidden": [], "subagent_calls": 0,
           "tool_calls": 0}
    for f in glob.glob(os.path.join(ROOT, "sess", run_id, "*", "*.jsonl")):
        for line in open(f):
            e = json.loads(line)
            a = e.get("attachment") if e.get("type") == "attachment" else None
            if not a:
                continue
            if a.get("type") == "instructions":
                res["instructions_loaded"] += [x["path"].replace(checkout + "/", "") for x in a.get("files", [])]
            if a.get("type") == "skill_listing":
                text = json.dumps(a)
                res["skills_listed"] = sorted(set(re.findall(r"- ([a-z0-9-]+): ", text.replace("\\n", "\n"))))
    for name, inp, parent in tool_calls(os.path.join(out, "transcript.jsonl")):
        res["tool_calls"] += 1
        if parent:
            res["subagent_calls"] += 1
        blob = json.dumps(inp)
        if name == "Skill":
            res["skills_invoked"].append(inp.get("skill") or inp.get("command"))
        paths = []
        if name in ("Read", "Edit", "Write"):
            paths.append(inp.get("file_path", ""))
        if name == "Bash":
            paths.append(inp.get("command", ""))
            if FORBIDDEN.search(inp.get("command", "")):
                res["forbidden"].append(inp.get("command", "")[:200])
        if name == "Task":
            paths.append(inp.get("prompt", ""))
        for p in paths:
            rel = p.replace(checkout + "/", "")
            for m in AGENT_TEXT.finditer(" " + rel):
                key = m.group(1)
                res["agent_text_opened"].setdefault(key, set()).add(name)
            if OUTSIDE.search(p):
                res["outside_access"].append(f"{name}: {p[:200]}")
    res["agent_text_opened"] = {k: sorted(v) for k, v in sorted(res["agent_text_opened"].items())}
    for line in open(os.path.join(out, "transcript.jsonl")):
        e = json.loads(line)
        if e.get("type") == "result":
            res["result"] = {k: e.get(k) for k in ("subtype", "is_error", "num_turns", "duration_ms", "total_cost_usd")}
    with open(os.path.join(out, "audit.json"), "w") as f:
        json.dump(res, f, indent=1)
    print(run_id, len(res["instructions_loaded"]), "instr;", len(res["skills_listed"]), "listed;",
          res["skills_invoked"], "invoked;", len(res["agent_text_opened"]), "agent files;",
          len(res["outside_access"]), "outside;", len(res["forbidden"]), "forbidden")


if __name__ == "__main__":
    main()
