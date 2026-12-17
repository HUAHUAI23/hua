"""在浅克隆中运行 review-gate 的 github-script，GitHub 返回值由本地替身提供。"""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import textwrap
import unittest

from test_flow import HERE, script

ROOT = HERE.parents[2]
WORKFLOW = (ROOT / ".github/workflows/hua-pr-checks.yml").read_text()
GATE = textwrap.dedent(WORKFLOW.split("\n  review-gate:", 1)[1].split("script: |\n", 1)[1])
API = r"""
const { pr, labels, files, comments, head } = JSON.parse(process.argv[1])
const context = { repo: { owner: 'team', repo: 'test' }, payload: { pull_request: pr } }
const github = {
  rest: {
    pulls: { get: () => ({ data: pr }), listFiles: files },
    issues: { get: () => ({ data: { title: '[TEST] test', labels } }), listComments: comments },
    git: { getCommit: () => ({ data: head }) },
    repos: { createCommitStatus: status => console.log(JSON.stringify(status)) },
  },
  paginate: list => list,
}
"""


class ReviewGate(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.env = dict(os.environ, HOME=temp.name, PATH=f"{temp.name}:{os.environ['PATH']}",
                        GIT_COMMITTER_DATE="2026-01-01T00:00:00Z", GH_HOST="offline.invalid")
        script(self.home / "gh", r'''
[[ "$1" == api && "$2" == repos/*/commits/* && "$3" == --jq ]]
jq -n --argjson verified "$VERIFIED" '{committer:{login:"web-flow"},commit:{verification:{verified:$verified}}} | '"$4"
''')
        self.git("init", "-qb", "main")
        self.git("config", "user.name", "test")
        self.git("config", "user.email", "test@example.invalid")
        self.git("commit", "--allow-empty", "-qm", "base")
        self.git("switch", "-qc", "topic")
        self.commit("feature")
        self.env["GIT_COMMITTER_DATE"] = "2026-01-03T00:00:00Z"
        self.sync("upstream")
        self.checkout = self.home / "gate"
        self.git("clone", "-q", "--depth=1", "-b", "main", self.home.as_uri(), self.checkout)
        for path in (".github/review-rules.yml", "hua/scripts/main-sync.mjs"):
            (self.checkout / path).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(ROOT / path, self.checkout / path)

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.home, env=self.env, text=True).strip()

    def commit(self, name):
        (self.home / name).write_text(name)
        self.git("add", name)
        self.git("commit", "-qm", name)

    def sync(self, name):
        self.git("switch", "-q", "main")
        self.commit(name)
        self.git("switch", "-q", "topic")
        self.git("merge", "-q", "--no-edit", "main")

    def gate(self, tier, *votes, verified=True, user=1, path="feature", base="main"):
        pr = dict(number=51, user=dict(id=1), changed_files=1,
                  body="Closes #42\nTask: TEST\nEngineer: E1-test\nReviewed-by: E2-test",
                  base=dict(ref=base, sha=self.git("rev-parse", base)),
                  head=dict(sha=self.git("rev-parse", "HEAD")))
        head = dict(committer=dict(date=self.git("show", "-s", "--format=%cI")),
                    parents=self.git("show", "-s", "--format=%P").split())
        comments = [dict(body=vote, user=dict(id=user), created_at=f"2026-01-02T00:00:0{i}Z")
                    for i, vote in enumerate(votes)]
        payload = dict(pr=pr, head=head, labels=[dict(name="review/" + tier)],
                       comments=comments, files=[dict(filename=path)])
        output = subprocess.check_output(
            ["node", "--input-type=commonjs", "-e", API + "\n;(async () => {\n" + GATE + "\n})()",
             json.dumps(payload)], cwd=self.checkout, text=True,
            env=dict(self.env, VERIFIED=json.dumps(verified)), timeout=10)
        status = json.loads(output)
        self.assertEqual(status["sha"], pr["head"]["sha"])
        return status["state"]

    def test_self_follows_verified_sync_chain_only_for_author(self):
        self.sync("next")
        self.assertEqual(self.gate("self", "/approve self"), "success")
        self.assertEqual(self.gate("self", "/approve self", user=2), "failure")
        self.assertEqual(self.gate("self", "/approve self", verified=False), "failure")
        self.assertEqual(self.gate("self", "/approve self", base="topic"), "failure")
        self.assertEqual(self.gate("self", "/approve self", "/changes B0-test"), "failure")

    def test_sync_does_not_cover_new_work_or_modified_merge_tree(self):
        self.commit("extra")
        self.sync("next")
        self.assertEqual(self.gate("self", "/approve self"), "failure")
        self.git("reset", "--soft", "HEAD~2")
        self.git("commit", "--amend", "-qm", "modified merge")
        self.assertEqual(self.gate("self", "/approve self"), "failure")

    def test_cross_keeps_reviewer_and_sensitive_path_requirements(self):
        approve = "/approve E2-test"
        self.assertEqual(self.gate("cross", approve), "success")
        self.assertEqual(self.gate("cross", approve, "/changes E2-test"), "failure")
        self.assertEqual(self.gate("cross", approve, path=".github/test"), "failure")
        self.assertEqual(self.gate("cross", approve, "/approve B0-test", path=".github/test"), "success")
