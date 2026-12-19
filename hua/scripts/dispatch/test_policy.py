"""不访问真实账号、目录或 tmux 的调度规则回归测试。"""

import unittest
from unittest.mock import patch

from policy import (agy_available, decision, limits, new_task, next_stage, priority,
                    ready, retry, timeout_reason)
from worker import command, error_kind, progress, unpack, usage


class Policy(unittest.TestCase):
    def setUp(self):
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
        self.assertTrue(timeout_reason(self.job, 1300, 100, 200))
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

    def test_streams(self):
        self.assertFalse(agy_available("Gemini Models 0%\nGemini Models 95%"))
        self.assertTrue(agy_available("Gemini Models 93%"))
        quota = "Gemini Models 0%\nClaude and GPT models 99%\nClaude and GPT models 100%"
        self.assertTrue(agy_available(quota, "claude-opus-5-5"))
        self.assertFalse(agy_available(quota, "gemini-4-neon"))
        self.assertEqual(error_kind("failed to spawn code-mode host"), "host")
        self.assertEqual(usage({"usage": {"input_tokens": 7, "output_tokens": 2}}), 9)
        self.job.update(sid="abc", reason="429")
        for pool in ("agy", "aiproxy", "codex"):
            args = command(dict(self.job, pool=pool))
            self.assertIn("abc", args)
            self.assertIn("--conversation" if pool == "agy" else "resume", args)
            self.assertNotIn("--effort", args)
