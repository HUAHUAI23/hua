"""独立 tmux 服务和临时 HOME。GitHub 与模型均由本地命令替身提供。"""

import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent


def script(path, source):
    path.write_text("#!/bin/bash\nset -eu\n" + source)
    path.chmod(0o700)


@unittest.skipUnless(shutil.which("tmux"), "需要 tmux")
class Flow(unittest.TestCase):
    def test_kill_resume_review_merge(self):
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as temp:
            home = Path(temp)
            env = dict(os.environ, HOME=temp, PATH=f"{home}:{os.environ['PATH']}",
                       TMUX_TMPDIR=temp, GH_HOST="offline.invalid", PYTHONPATH=str(HERE))
            env.pop("TMUX", None)
            env.pop("TMUX_PANE", None)

            def call(*args):
                subprocess.run(args, env=env, check=True, timeout=40)

            script(home / "codex", r'''
echo '{"type":"thread.started","thread_id":"test-session"}'
if [[ "$2" != resume ]]; then exec sleep 60; fi
[[ "$*" == *"test-session"* ]]
echo '{"type":"turn.completed","usage":{"input_tokens":23,"output_tokens":7}}'
touch "$HOME/pr"
''')
            script(home / "agy", r'''
if [[ "$1" == usage ]]; then printf "Gemini Models Weekly 90%%\\nGemini Models Five Hour 90%%\\n"; exit 0; fi
echo '{"event":"init","conversation_id":"review-session","init":{"model":"test"}}'
echo '{"event":"step_update","step_update":{"tool_name":"git","tool_info":{"parameters":{"CommandLine":"git diff"}}}}'
echo '{"event":"result","result":{"status":"SUCCESS","usage":{"total_tokens":5}}}'
touch "$HOME/approved"
''')
            script(home / "gh", r'''
case "$1 $2" in
  "issue list") echo '[{"number":42,"body":"估时 1 人日","title":"[TEST] 演练","labels":[{"name":"ready"},{"name":"pool/codex"},{"name":"effort/low"}]}]' ;;
  "issue view") echo '{"comments":[{"body":"完成 #51"}]}' ;;
  "issue edit") echo "$*" >> "$HOME/labels" ;;
  "pr list")
    if [[ "$*" == *closingIssuesReferences* ]]; then
      if [[ -e "$HOME/pr" ]]; then echo '[{"number":51,"isCrossRepository":false,"headRefName":"e1/TEST-1-flow","closingIssuesReferences":[{"number":42}]}]'; else echo '[]'; fi
    else echo 51; fi ;;
  "pr view")
    if [[ "$*" == *statusCheckRollup* ]]; then [[ "$*" == *headRefName* ]]; fi
    vote='[]'; state=OPEN
    if [[ -e "$HOME/approved" ]]; then vote='[{"body":"/approve E2-test","createdAt":"2026-01-02"}]'; fi
    if [[ -e "$HOME/returned" ]]; then vote='[{"body":"/changes E2-test","createdAt":"2026-01-03"}]'; fi
    if [[ -e "$HOME/merged" ]]; then state=MERGED; fi
    echo '{"number":51,"title":"test","state":"'"$state"'","body":"Task: TEST\nEngineer: E1-test\nReviewed-by: E2-test","isDraft":false,"headRefName":"e1/TEST-1-flow","headRefOid":"abc","baseRefName":"main","mergeStateStatus":"CLEAN","mergeable":"MERGEABLE","commits":[{"committedDate":"2026-01-01"}],"comments":'"$vote"',"statusCheckRollup":[]}' ;;
  "repo view") echo local/test ;;
  "api "*/status) echo success ;;
  "api "*/compare/main...abc*) echo '{"status":"ahead","behind_by":0}' ;;
  "api "*/check-runs*) cat "$HOME/check-runs.json" ;;
  "pr merge") touch "$HOME/merged" ;;
  "pr comment") exit 0 ;;
  *) echo "未预期 gh $*" >&2; exit 1 ;;
esac
''')
            call("tmux", "-f", "/dev/null", "new-session", "-ds", "hua-dispatch", "sleep 50")
            try:
                call(sys.executable, "-B", str(Path(__file__).resolve()), "exercise")
            finally:
                call("tmux", "kill-server")


def exercise():
    import signal
    import time
    from common import ROOT, STATE, TASKS, read, run, save
    from controller import cycle, maintenance
    from runtime import jobs, store

    STATE.mkdir(parents=True)
    TASKS.mkdir(parents=True)
    (STATE / "pools.conf").write_text("codex 1\nagy 1\n")
    for slot in ["E1", "E2"]:
        directory = ROOT / slot / "hua"
        directory.mkdir(parents=True)
        run("git", "init", "-q", cwd=directory)
        run("git", "config", "user.name", f"{slot}-test", cwd=directory)
    cycle(only=99)
    assert not jobs()
    with subprocess.Popen(["sleep", "30"], cwd=directory / ".git") as busy:
        try:
            cycle(only=42)
            assert not jobs()
        finally:
            busy.terminate()
    maintenance(only=42)
    assert not (STATE / "reported").exists()
    run(HERE.parent / "dispatch.sh", "pause", "codex")
    cycle()
    assert not jobs()
    run(HERE.parent / "dispatch.sh", "resume", "codex")

    def wait(field):
        path = TASKS / (jobs()[0]["key"] + ".result")
        for _ in range(150):
            info = read(path, {})
            if info.get(field):
                return info
            time.sleep(0.05)
        raise TimeoutError(run("tmux", "capture-pane", "-pt", "hua-dispatch:1"))

    cycle()
    first = wait("sid")
    assert first["sid"] == "test-session"
    os.kill(first["child"], signal.SIGKILL)
    assert wait("end")["code"] == -9
    cycle()
    assert jobs()[0]["attempt"] == 2
    assert wait("end")["tokens"] == 30
    cycle()
    assert jobs()[0]["pool"] == "agy" and jobs()[0]["slot"] == "E2"
    assert wait("end")["tokens"] == 5
    cycle()
    waiting = jobs()[0]
    assert waiting["state"] == "waiting"
    # 旧版在错误槽位排队的修复不能占用空闲的 E2，也不能在 E1 续接 E2 的会话。
    returned = Path.home() / "returned"
    returned.touch()
    with subprocess.Popen(["sleep", "30"], cwd=ROOT / "E1/hua") as busy:
        try:
            for state in ("queued", "running"):
                store(dict(waiting, state=state, kind="fix", slot="E2", pool="codex", sid="wrong-slot"))
                cycle()
                queued = jobs()[0]
                assert queued["state"] == "queued" and queued["slot"] == "E1"
                assert queued["sid"] is None and queued["branch"] == "e1/TEST-1-flow"
        finally:
            busy.terminate()
            returned.unlink()
    store(waiting)
    assert not run("env", "HUA_MERGE_ONLY_PR=52", HERE.parent / "auto-merge.sh")
    checks = Path.home() / "check-runs.json"
    commit = dict(name="commit-check", status="completed", conclusion="success")
    build = dict(name="ci-build", status="completed", conclusion="success", check_suite={"id": 2},
                 started_at="2026-01-01T00:00:00Z", completed_at="2026-01-01T00:01:00Z")
    summary = dict(name="ci", status="completed", conclusion="success", check_suite={"id": 2},
                   started_at="2026-01-01T00:03:00Z")
    late = dict(summary, check_suite={"id": 1}, started_at="2026-01-01T00:02:00Z")
    shard = dict(name="Test changed files (1/3)", status="in_progress", check_suite={"id": 2})
    for runs in ([], [dict(summary, conclusion="skipped")], [build], [build, shard, late], [build, late, dict(summary, conclusion="failure")],
                 [build, dict(summary, started_at="2025-12-31T23:59:00Z")],
                 [dict(build, check_suite=None), summary]):
        save(checks, {"check_runs": [commit, *runs]})
        assert not run("env", "HUA_MERGE_ONLY_PR=51", HERE.parent / "auto-merge.sh"), runs
        assert not (Path.home() / "merged").exists()
    save(checks, {"check_runs": [commit, build, summary, late]})
    assert "已合并 #51" in run("env", "HUA_MERGE_ONLY_PR=51", HERE.parent / "auto-merge.sh")
    cycle()
    assert jobs()[0]["state"] == "done"
    for log in TASKS.glob("*.log"):
        assert log.read_text().splitlines()[0].strip().endswith("-session")
    print((TASKS / "tasks.csv").read_text())


if __name__ == "__main__" and sys.argv[1:] == ["exercise"]:
    exercise()
