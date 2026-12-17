"""真实 Git 历史与 SSH 签名，只替换 GitHub 的提交查询。"""

import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from test_flow import HERE, script


class CommitCheck(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.env = dict(os.environ, HOME=temp.name, PATH=f"{temp.name}:{os.environ['PATH']}",
                        GITHUB_BASE_REF="main", LOGIN="web-flow", VERIFIED="true")
        script(self.home / "gh", '''
[[ "$1" == api && "$2" == "repos/{owner}/{repo}/commits/$(git rev-parse HEAD)" && "$3" == --jq ]]
jq -n --arg login "$LOGIN" --argjson verified "$VERIFIED" \
  '{committer:{login:$login},commit:{verification:{verified:$verified}}}' | jq -r "$4"
''')
        self.git("init", "-qb", "main")
        self.git("config", "user.name", "E3-test")
        self.git("config", "user.email", "test@example.invalid")
        subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", "key"],
                       cwd=self.home, check=True)
        self.git("config", "gpg.format", "ssh")
        self.git("config", "user.signingkey", str(self.home / "key"))
        registry = self.home / ".github"
        registry.mkdir()
        (registry / "engineers.yml").write_text("engineers:\n  - id: E3-test\n")
        (registry / "allowed_signers").write_text("E3-test " + (self.home / "key.pub").read_text())
        self.git("commit", "--allow-empty", "-qm", "base")
        self.git("branch", "topic")
        self.commit("upstream")
        self.git("switch", "-q", "topic")
        self.commit("feature")

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.home, env=self.env, text=True).strip()

    def commit(self, name, sign="-S"):
        (self.home / name).write_text(name)
        self.git("add", name)
        self.git("commit", sign, "-qm", f"fix: {name}\n\nTask: TEST\nEngineer: E3-test")

    def check_commits(self, accepted, **env):
        result = subprocess.run(["node", HERE.parent / "check-commits.mjs", "main", "HEAD", "e3/TEST"],
                                cwd=self.home, env=dict(self.env, **env), text=True, capture_output=True)
        self.assertEqual(result.returncode, 0 if accepted else 1, result.stderr)
        if not accepted:
            self.assertIn(self.git("rev-parse", "HEAD")[:8], result.stderr)
        return result.stderr

    def test_only_verified_web_flow_sync_passes(self):
        self.git("merge", "-q", "--no-edit", "main")
        self.check_commits(True)
        self.check_commits(False, VERIFIED="false")
        self.check_commits(False, LOGIN="other")
        self.check_commits(False, GITHUB_BASE_REF="release")

    def test_extra_content_in_merge_is_rejected(self):
        self.git("merge", "-q", "--no-edit", "main")
        (self.home / "feature").write_text("extra")
        self.git("commit", "-qa", "--amend", "--no-edit")
        self.check_commits(False)

    def test_merge_without_main_parent_is_rejected(self):
        self.git("switch", "-qc", "side")
        self.commit("side")
        self.git("switch", "-q", "topic")
        self.commit("another")
        self.git("merge", "-q", "--no-edit", "side")
        self.check_commits(False)

    def test_unsigned_ordinary_commit_is_rejected(self):
        self.commit("unsigned", "--no-gpg-sign")
        self.assertIn("未签名", self.check_commits(False))
