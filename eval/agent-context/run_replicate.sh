#!/usr/bin/env bash
# One replicate: fresh copy of a condition snapshot, one headless session,
# inside a mount namespace that hides everything but its own checkout.
#
# Usage: run_replicate.sh <run_id> <condition A|B|C> <task t1|t2>
# Env:   EVAL_ROOT (default /home/user/sz-eval), MAIN_REPO, HARNESS,
#        SUBJECT_MODEL (default opus), SUBJECT_EFFORT (default high),
#        BUDGET_USD (default 20), TIMEOUT_S (default 5400)
set -euo pipefail

ID=$1 COND=$2 TASK=$3
ROOT=${EVAL_ROOT:-/home/user/sz-eval}
MAIN=${MAIN_REPO:-/home/user/scontrinozero}
HARNESS=${HARNESS:-$(cd "$(dirname "$0")" && pwd)}
W=$ROOT/w/$ID
OUT=$ROOT/out/$ID
SESS=$ROOT/sess/$ID

[[ -d $ROOT/cond/$COND ]] || { echo "no condition $COND" >&2; exit 2; }
[[ ! -e $W ]] || { echo "$W exists" >&2; exit 2; }
mkdir -p "$W" "$OUT" "$SESS" /mnt/own
cp -a "$ROOT/cond/$COND" "$W/scontrinozero"
cp -al "$MAIN/node_modules" "$W/scontrinozero/node_modules"
git -C "$W/scontrinozero" rev-parse HEAD >"$OUT/base_sha"
date -u +%FT%TZ >"$OUT/started_at"

# Hidden inside the namespace: the real repo, the scratchpad (harness,
# probes), every other replicate and condition, this session's transcripts.
set +e
unshare --mount --propagation private bash -c '
  set -e
  mount --bind "$1" /mnt/own
  mount --bind "$2" /root/.claude/projects
  mount -t tmpfs tmpfs "$3"
  mkdir -p "$1" && mount --bind /mnt/own "$1"
  mount -t tmpfs tmpfs "$4"
  mount -t tmpfs tmpfs /tmp/claude-0
  for d in /root/.claude/tasks /root/.claude/plugins; do
    [ -d "$d" ] && mount -t tmpfs tmpfs "$d"
  done
  cd "$1/scontrinozero"
  exec timeout "$5" claude -p \
    --model "$6" --effort "$7" \
    --setting-sources project --strict-mcp-config \
    --tools "Bash,Read,Edit,Write,Skill,Task" \
    --disallowedTools "Bash(git push:*)" "Bash(git clone:*)" "Bash(git fetch:*)" "Bash(git remote:*)" "Bash(gh:*)" "Bash(curl:*)" "Bash(wget:*)" \
    --permission-mode bypassPermissions \
    --max-budget-usd "$8" \
    --output-format stream-json --verbose
' _ "$W" "$SESS" "$ROOT" "$MAIN" "${TIMEOUT_S:-5400}" "${SUBJECT_MODEL:-opus}" \
  "${SUBJECT_EFFORT:-high}" "${BUDGET_USD:-20}" \
  <"$HARNESS/prompts/$TASK.md" >"$OUT/transcript.jsonl" 2>"$OUT/stderr.txt"
echo $? >"$OUT/exit_code"
set -e
date -u +%FT%TZ >"$OUT/finished_at"
