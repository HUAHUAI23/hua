"""用离线 gh 验证自动合并对 main、PR head 和检查结果的约束。"""

import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from test_flow import HERE, script


class AutoMerge(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.env = dict(os.environ, HOME=temp.name, PATH=f"{temp.name}:{os.environ['PATH']}",
                        GH_HOST="offline.invalid", DRY_RUN="0", HUA_MERGE_ONLY_PR="")
        self.pr = dict(number=51, title="test", baseRefName="main", headRefOid="abc",
                       mergeable="MERGEABLE", mergeStateStatus="CLEAN",
                       body="Task: TEST\nEngineer: E1-test\nReviewed-by: E2-test",
                       comments=[dict(body="/approve E2-test", createdAt="2")],
                       commits=[dict(committedDate="1")])
        self.comparison = dict(status="ahead", behind_by=0)
        script(self.home / "gh", r'''
case "$1 $2" in
  "repo view") echo local/test ;;
  "pr list") echo 51; echo 52 ;;
  "pr view") jq --argjson n "$3" '.number=$n' "$HOME/pr.json" ;;
  "api "*/status) echo success ;;
  "api "*/check-runs*) echo '{"check_runs":[{"name":"commit-check","conclusion":"success"},{"name":"ci","status":"completed","conclusion":"success"}]}' ;;
  "api "*/compare/main...*) cat "$HOME/comparison.json" ;;
  "pr merge"|"pr comment"|"pr update-branch") echo "$*" >> "$HOME/actions" ;;
  *) echo "未预期 gh $*" >&2; exit 1 ;;
esac
''')

    def cycle(self, **env):
        for key in ("pr", "comparison"):
            (self.home / f"{key}.json").write_text(json.dumps(getattr(self, key)))
        actions = self.home / "actions"
        actions.write_text("")
        subprocess.run([HERE.parent / "auto-merge.sh"], env={**self.env, **env},
                       check=True, capture_output=True, timeout=10)
        return actions.read_text()

    def test_only_one_merge_pinned_to_checked_head(self):
        actions = self.cycle()
        self.assertIn("pr merge 51 --match-head-commit abc", actions)
        self.assertNotIn("pr merge 52", actions)

    def test_cannot_merge_without_current_main(self):
        for self.comparison in ({}, dict(status="diverged", behind_by=1)):
            self.assertNotIn("pr merge", self.cycle())
        self.comparison = dict(status="ahead", behind_by=0)
        self.pr["mergeStateStatus"] = "BEHIND"
        self.assertNotIn("pr merge", self.cycle())
