"""不访问真实账号、目录或 tmux 的调度规则回归测试。"""

from pathlib import Path
import unittest
from unittest.mock import patch

from codex_quota import report
from common import model_config
from policy import (decision, limits, new_task, next_stage, priority,
                    ready, remaining_quota, retry, timeout_reason)
from worker import command, error_kind, may_report_error, progress, unpack, usage


class Policy(unittest.TestCase):
    def setUp(self):
        # 不读取本机正在使用的 models.conf。
        self.enterContext(patch("common.MODELS", Path("/nonexistent/models.conf")))
        self.issue = dict(number=42, labels={"ready", "pool/codex", "effort/low"},
                          body="Depends on #4, #5\n估时 0.5 人日")
        self.job = new_task(self.issue, "E1", "codex", "E3-id")
        self.health = {}

    def test_queue(self):
        self.assertFalse(ready(self.issue, lambda n: n == 4))
        self.assertTrue(ready(self.issue, lambda n: n in (4, 5)))
        self.assertLess(priority(dict(self.issue, milestone={"title": "M1"})), priority(self.issue))
        self.assertLess(priority(dict(self.issue, labels={"critical"})), priority(self.issue))
        self.assertEqual(limits("codex 2 # x\nagy 1")["aiproxy"], 0)
        with self.assertRaises(ValueError):
            limits("codex -1")

    def test_retry(self):
        retry(self.job, self.health, "host", 1, "host")
        self.assertEqual((self.job["after"], self.job["retries"]), (61, 0))
        retry(self.job, self.health, "rate", 2, "429")
        self.assertEqual(self.health["until"], 722)
        retry(self.job, self.health, "quota", 3, "limit")
        self.assertEqual(self.health["until"], 1803)
        self.assertIsNone(self.job["pool"])
        retry(self.job, self.health, "early", 4, "没有 PR")
        self.assertEqual(self.job["state"], "blocked")

    def test_manual_and_hang(self):
        self.job["start"] = 100
        self.assertFalse(timeout_reason(self.job, 2499, 100, 200))
        self.assertTrue(timeout_reason(self.job, 2500, 100, 200))
        self.assertTrue(timeout_reason(self.job, 3900, 3800, 150))
        self.assertTrue(timeout_reason(self.job, 7400, 7300, 7300))
        retry(self.job, self.health, "manual", 1, "")
        self.assertEqual(self.job["state"], "manual")
        for _ in range(2):
            retry(self.job, self.health, "hang", 2, "")
        self.assertEqual(self.job["state"], "blocked")

    def test_review(self):
        self.enterContext(patch("rebase.read", return_value={}))
        next_stage(self.job, "review", None)
        self.assertEqual((self.job["slot"], self.job["effort"]), (None, "high"))
        pr = dict(number=42, commits=[dict(committedDate="1")], comments=[dict(createdAt="2", body="/changes E3-id")])
        self.assertEqual(decision(pr, "E3-id"), "changes")
        pr["commits"][0]["committedDate"] = "3"
        self.assertIsNone(decision(pr, "E3-id"))
        next_stage(self.job, "fix", "E1")
        self.assertEqual((self.job["slot"], self.job["pool"]), ("E1", "codex"))

    def test_agy_progress(self):
        step = dict(state="ACTIVE", tool_name="run_command",
                    tool_info=dict(parameters=dict(CommandLine="git diff"), output="private"))
        self.assertEqual(progress(unpack(dict(event="step_update", step_update=step))),
                         "ACTIVE run_command git diff")

    def test_model_config(self):
        models, reserve = model_config("agy high gemini-4-carbon-high\nclaude low claude-sonnet-5-6 medium # x\nreserve agy 55 45")
        self.assertEqual(models["claude", "low"], ("claude-sonnet-5-6", "medium"))
        self.assertEqual(reserve, {"agy": (55, 45)})
        for line in ("claude high claude-opus-5-6", "codex high x", "agy huge x", "reserve agy 40", "reserve agy 40 4x"):
            with self.assertRaises(ValueError):
                model_config(line)

    def test_claude_stream(self):
        text = dict(type="assistant", message=dict(content=[
            dict(type="text", text="检查"), dict(type="tool_use", name="Bash", input=dict(command="git diff"))]))
        self.assertEqual(progress(text), "检查 Bash {'command': 'git diff'}")
        self.assertFalse(may_report_error(text))
        self.assertFalse(may_report_error(dict(type="result", is_error=False, result="已修复 429")))
        self.assertTrue(may_report_error(dict(type="result", is_error=True)))
        self.assertTrue(may_report_error(dict(message="You've hit your weekly limit")))
        self.assertEqual(error_kind("You've hit your weekly limit · resets 4pm"), "quota")
        self.assertEqual(error_kind("No conversation found with session ID: x", resuming=True), "missing_session")

    def test_streams(self):
        quota = ("Gemini Models Weekly Limit Remaining 41%\nGemini Models Five Hour Limit Remaining 95%\n"
                 "Claude and GPT models Weekly Limit Remaining 99%\n"
                 "Claude and GPT models Five Hour Limit Remaining 98%")
        self.assertEqual(remaining_quota("agy", quota, {"gemini-helium-high"}), (95, 41))
        self.assertEqual(remaining_quota("agy", quota, {"claude-opus-5-5"}), (98, 99))
        self.assertIsNone(remaining_quota("agy", quota.splitlines()[0], {"gemini-helium-high"}))
        self.assertIsNone(remaining_quota("agy", "", {"gemini-helium-high"}))
        quota = "Current session: 8% used · resets\nCurrent week (all models): 81% used\n  98%  Start fresh"
        self.assertEqual(remaining_quota("claude", quota), (92, 19))
        self.assertIsNone(remaining_quota("claude", "Not logged in"))
        weekly = dict(usedPercent=64, windowDurationMins=10080)
        text = report(dict(rateLimits=dict(primary=weekly, secondary=None)))
        self.assertEqual(remaining_quota("codex", text), (100, 36))
        text = report(dict(rateLimits=dict(primary=dict(usedPercent=30, windowDurationMins=300), secondary=weekly)))
        self.assertEqual(remaining_quota("codex", text), (70, 36))
        self.assertIsNone(remaining_quota("codex", report(dict(rateLimits=dict(primary=None, secondary=None)))))
        self.assertEqual(model_config("reserve codex 0 35")[1], {"codex": (0, 35)})
        self.assertEqual(error_kind("failed to spawn code-mode host"), "host")
        self.assertEqual(usage({"usage": {"input_tokens": 7, "output_tokens": 2}}), 9)
        self.job.update(sid="abc", reason="429")
        for pool in ("agy", "aiproxy", "codex", "claude"):
            args = command(dict(self.job, pool=pool))
            self.assertTrue(any("不要等待或轮询 CI" in arg for arg in args))
            self.assertIn("abc", args)
            self.assertIn({"agy": "--conversation", "claude": "--resume"}.get(pool, "resume"), args)
            self.assertEqual("--effort" in args, pool == "claude")
