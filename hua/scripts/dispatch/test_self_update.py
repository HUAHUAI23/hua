"""用临时 origin 和管理克隆验证派活脚本更新，不启动真实控制器。"""

from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

from common import run
from controller import self_update


class SelfUpdate(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.origin = root / "origin"
        self.repo = root / "P4/hua"
        self.repo.parent.mkdir()
        run("git", "init", "-q", "-b", "main", self.origin)
        self.commit(self.origin, "README", "initial")
        run("git", "clone", "-q", self.origin, self.repo)
        self.start = run("git", "-C", self.repo, "rev-parse", "HEAD")
        self.enterContext(patch("controller.ROOT", root))
        self.enterContext(patch("controller.HERE", self.repo / "hua/scripts/dispatch"))
        self.alert = self.enterContext(patch("controller.alert"))
        self.restart = self.enterContext(patch("controller.os.execv"))

    def commit(self, repo, path, text):
        file = repo / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text)
        run("git", "-C", repo, "add", path)
        run("git", "-C", repo, "-c", "user.name=test", "-c", "user.email=test@example.org",
            "commit", "-q", "--no-gpg-sign", "-m", text)
        return run("git", "-C", repo, "rev-parse", "HEAD")

    def test_restart_after_fast_forward_preserves_python_flags_and_arguments(self):
        self.commit(self.origin, "hua/scripts/dispatch/prompts/work.txt", "prompt")
        target = self.commit(self.origin, "README", "later")
        args = ["python3", "-Bu", "hua/scripts/dispatch/controller.py", "run", "--only", "42"]
        with patch("sys.orig_argv", args):
            self_update(None)
        self.assertEqual(run("git", "-C", self.repo, "rev-parse", "HEAD"), target)
        self.restart.assert_called_once_with(sys.executable, [sys.executable, *args[1:]])
        self.alert.assert_not_called()
        self_update(None)
        self.restart.assert_called_once()

    def test_unrelated_commit_only_fetches(self):
        target = self.commit(self.origin, "README", "docs")
        self_update(None)
        self.assertEqual(run("git", "-C", self.repo, "rev-parse", "origin/main"), target)
        self.assertEqual(run("git", "-C", self.repo, "rev-parse", "HEAD"), self.start)
        self.restart.assert_not_called()
        self.alert.assert_not_called()

    def test_dirty_checkout_waits_until_clean(self):
        self.commit(self.origin, "hua/scripts/auto-merge.sh", "merge")
        local = self.repo / "local"
        local.write_text("keep")
        loaded = self_update(None)
        self.alert.assert_called_once()
        self.assertEqual(local.read_text(), "keep")
        self.assertEqual(run("git", "-C", self.repo, "rev-parse", "HEAD"), self.start)
        self.restart.assert_not_called()
        local.unlink()
        self_update(loaded)
        self.restart.assert_called_once()

    def test_divergence_alerts_without_merging(self):
        local = self.commit(self.repo, "local", "local")
        self.commit(self.origin, "hua/scripts/b0-pending.sh", "pending")
        with patch("controller.traceback.print_exc"):
            self_update(None)
        self.alert.assert_called_once()
        self.restart.assert_not_called()
        self.assertEqual(run("git", "-C", self.repo, "rev-parse", "HEAD"), local)
