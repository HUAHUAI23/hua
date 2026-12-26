"""用离线 gh 和临时 Git 仓库验证自动合并。"""

import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch

from controller import reconcile, stage
from policy import decision, new_task
from rebase import needs_rebase, ready, record_path, waiting_for_checks
from test_flow import HERE, script
from worker import command


class AutoMerge(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.env = dict(os.environ, HOME=temp.name, PATH=f"{temp.name}:{os.environ['PATH']}",
                        GH_HOST="offline.invalid", DRY_RUN="0", HUA_MERGE_ONLY_PR="51")
        self.enterContext(patch("rebase.STATE", self.home / "pro/hua-mina/.hua-dispatch"))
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
  "pr view") [[ "$*" == *"--json state "* ]] && { echo "${FIRST_STATE:-OPEN}"; exit; }
    jq --argjson n "$3" '.number=$n' "$HOME/pr.json" ;;
  "issue view") cat "$HOME/issue.json" ;;
  "api "*/status) [[ "${GATE:-}" == failure ]] || echo "${GATE:-通过：E2-test}" ;;
  "api "*/check-runs*)
    if [[ "$2" == */commits/"${WAIT_SHA:-none}"/check-runs* ]]; then
      echo '{"check_runs":[{"name":"commit-check","conclusion":"success"}]}'
    else
      jq -n --arg signature "${SIGNATURE:-success}" --arg ci "${SUMMARY:-success}" \
        '{check_runs:[{name:"commit-check",conclusion:$signature},{name:"ci",status:"completed",conclusion:$ci}]}'
    fi ;;
  "api "*/compare/main...*) cat "$HOME/comparison.json" ;;
  "api "*/git/commits/*) git show -s --format='{"tree":{"sha":"%T"}}' "${2##*/}" ;;
  "api "*/commits/*)
    git -C "$HOME" show -s --format='{"tree":{"sha":"%T"},"parents":"%P"}' "${2##*/}" |
      jq --argjson verified "${VERIFIED:-true}" '{committer:{login:"web-flow"},
        commit:{tree,verification:{verified:$verified}},parents:(.parents|split(" ")|map({sha:.}))}' ;;
  "pr update-branch")
    echo "$*" >> "$HOME/actions"
    [[ -z "${CONFLICT:-}" ]] || exit 1
    git merge -q --no-edit main ;;
  "pr merge"|"pr comment") echo "$*" >> "$HOME/actions" ;;
  *) echo "未预期 gh $*" >&2; exit 1 ;;
esac
''')

    def cycle(self, **env):
        for key in ("pr", "comparison"):
            (self.home / f"{key}.json").write_text(json.dumps(getattr(self, key)))
        actions = self.home / "actions"
        actions.write_text("")
        result = subprocess.run([HERE.parent / "auto-merge.sh"], env={**self.env, **env},
                                check=True, capture_output=True, text=True, cwd=self.home, timeout=10)
        self.assertEqual(result.stderr, "")
        return actions.read_text()

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.home, env=self.env, text=True).strip()

    def commit(self, name):
        (self.home / name).write_text(name)
        self.git("add", name)
        self.git("commit", "-qm", name)
        return self.git("rev-parse", "HEAD")

    def behind(self, feature="feature"):
        self.git("init", "-qb", "main")
        self.git("config", "user.name", "test")
        self.git("config", "user.email", "test@example.invalid")
        self.git("remote", "add", "origin", ".")
        base = self.commit("base")
        main = self.commit("upstream")
        self.git("switch", "-qc", "topic", base)
        self.pr.update(mergeStateStatus="BEHIND", headRefOid=self.commit(feature))
        self.comparison = dict(status="diverged", behind_by=1, base_commit=dict(sha=main))

    def advance_after_sync(self):
        self.behind()
        self.assertEqual(self.cycle(), "pr update-branch 51\n")
        head = self.git("rev-parse", "HEAD")
        self.pr.update(mergeStateStatus="CLEAN", headRefOid=head, commits=[dict(committedDate="3")])
        self.git("switch", "-q", "main")
        self.comparison["base_commit"]["sha"] = self.commit("next")
        self.git("switch", "-q", "topic")
        return head

    def test_synced_head_merges_after_main_update_only_with_green_checks(self):
        head = self.advance_after_sync()
        self.assertEqual(self.cycle(WAIT_SHA=head), "")
        self.assertEqual(self.cycle(SUMMARY="failure"), "")
        self.pr.update(state="OPEN", headRefName="e1/TEST",
                       statusCheckRollup=[dict(name="ci", conclusion="FAILURE")])
        issue = dict(number=42, labels={"in-review"}, body="")
        job = new_task(issue, "E1", "codex", "E2-test")
        tree = self.git("rev-parse", "HEAD^{tree}")
        with (patch("controller.set_label"), patch("controller.compare_main", return_value=self.comparison),
              patch("rebase.gh", return_value={"tree": {"sha": tree}})):
            stage(job, issue, self.pr)
        self.assertEqual((job["kind"], job["slot"]), ("fix", "E1"))
        self.assertIn(f"pr merge 51 --match-head-commit {head}", self.cycle())

    def test_progress_only_main_commits_do_not_restart_checks(self):
        self.behind()
        self.git("switch", "-q", "topic")
        self.git("merge", "-q", "--no-edit", "main")
        head = self.git("rev-parse", "HEAD")
        self.git("switch", "-q", "main")
        for name in ("hua/docs/STATUS.md", "hua/scripts/dispatch/controller.py"):
            (self.home / name).parent.mkdir(parents=True, exist_ok=True)
            base = self.commit(name)
        self.git("switch", "-q", "topic")
        self.pr.update(mergeStateStatus="CLEAN", headRefOid=head)
        self.comparison = dict(status="diverged", behind_by=2, base_commit=dict(sha=base))
        self.assertEqual(self.cycle(SUMMARY="failure"), "")
        with patch("rebase.gh", return_value=self.comparison):
            self.assertTrue(waiting_for_checks(self.pr, self.comparison))
        self.assertIn(f"pr merge 51 --match-head-commit {head}", self.cycle())

        self.git("switch", "-q", "main")
        self.comparison["base_commit"]["sha"] = self.commit("product")
        self.git("switch", "-q", "topic")
        self.assertEqual(self.cycle(), "pr update-branch 51\n")

    def test_waiting_for_checks_does_not_extend_sync_beyond_one_day(self):
        head = self.advance_after_sync()
        path = record_path(self.pr)
        record = json.loads(path.read_text())
        record["synced_at"] = time.time() - 23 * 3600
        path.write_text(json.dumps(record))
        self.assertEqual(self.cycle(WAIT_SHA=head), "")
        waiting = json.loads(path.read_text())
        self.assertEqual(waiting["synced_at"], record["synced_at"])
        waiting["synced_at"] = time.time() - 86401
        path.write_text(json.dumps(waiting))
        self.assertEqual(self.cycle(), "pr update-branch 51\n")
        self.assertGreater(json.loads(path.read_text())["synced_at"], record["synced_at"])

    def test_new_approval_requires_its_own_sync(self):
        self.advance_after_sync()
        self.pr["comments"].extend([dict(body="/changes E2-test", createdAt="4"),
                                    dict(body="/approve E2-test", createdAt="5")])
        self.assertEqual(self.cycle(), "pr update-branch 51\n")

    def test_merge_tree_conflict_after_sync_routes_to_branch_owner(self):
        self.advance_after_sync()
        self.git("switch", "-q", "main")
        (self.home / "feature").write_text("conflict")
        self.git("add", "feature")
        self.git("commit", "-qm", "conflict")
        self.comparison["base_commit"]["sha"] = self.git("rev-parse", "HEAD")
        self.git("switch", "-q", "topic")
        actions = self.cycle()
        self.assertIn("pr comment 51", actions)
        self.assertNotIn("pr update-branch", actions)
        self.assertNotIn("pr merge", actions)
        self.assertTrue(needs_rebase(self.pr))
        self.assertEqual(self.cycle(), "")

    def self_review(self, *labels):
        self.pr.update(author=dict(login="team"), closingIssuesReferences=[dict(number=42)],
                       comments=[dict(body="/approve self\n已验收", author=dict(login="team"), createdAt="2")])
        self.env["GATE"] = "self PR #51 issue #42"
        issue = dict(title="[TEST] 演练", labels=[dict(name=name) for name in labels])
        (self.home / "issue.json").write_text(json.dumps(issue))

    def test_self_merge_checks_issue_gate_and_author(self):
        for labels in ((), ("review/cross",), ("review/self", "review/cross")):
            self.self_review(*labels)
            self.assertEqual(self.cycle(), "")
        self.self_review("review/self")
        for gate in ("self PR #52 issue #42", "self PR #51 issue #43", "通过：E2-test"):
            self.assertEqual(self.cycle(GATE=gate), "")
        self.assertEqual(self.cycle(WAIT_SHA="abc"), "")
        self.assertIn("Reviewed-by: self", self.cycle())
        self.pr["comments"].append(dict(body="/changes B0-test", createdAt="3"))
        self.assertEqual(self.cycle(), "")

    def test_conflict_without_gate_only_notifies_for_author_self_review(self):
        self.self_review("review/self")
        self.pr["mergeable"] = "CONFLICTING"
        approval = self.pr["comments"][0]
        for author in (None, dict(login="other")):
            approval["author"] = author
            self.assertEqual(self.cycle(GATE="failure"), "")
        approval["author"] = self.pr["author"]
        self.assertIn("pr comment 51", self.cycle(GATE="failure"))
        self.assertTrue(needs_rebase(self.pr))
        self.assertEqual(self.cycle(GATE="failure"), "")

    def test_self_sync_uses_remaining_window_when_main_advances(self):
        self.self_review("review/self")
        head = self.advance_after_sync()
        self.assertIn(f"pr merge 51 --match-head-commit {head}", self.cycle())
        self.pr["comments"].append(dict(body="/changes B0-test", createdAt="4"))
        self.assertEqual(self.cycle(), "")

    def test_self_sync_waits_for_current_checks_without_dispatching_another_review(self):
        self.behind()
        self.self_review("review/self")
        self.assertEqual(self.cycle(), "pr update-branch 51\n")
        head = self.git("rev-parse", "HEAD")
        self.pr.update(mergeStateStatus="CLEAN", headRefOid=head, commits=[dict(committedDate="3")],
                       state="OPEN", headRefName="e1/TEST", statusCheckRollup=[])
        self.comparison = dict(status="ahead", behind_by=0)
        for checks in (dict(GATE="failure"), dict(SIGNATURE="failure"), dict(WAIT_SHA=head), dict(SUMMARY="failure")):
            self.assertEqual(self.cycle(**checks), "")
        self.assertIn(f"pr merge 51 --match-head-commit {head}", self.cycle())
        issue = dict(number=42, labels={"in-review", "review/self"}, body="")
        job = new_task(issue, "E5", "codex", "E2-test")
        with patch("controller.set_label"), patch.dict(os.environ, self.env):
            stage(job, issue, self.pr)
            self.assertEqual(job["state"], "waiting")
            self.pr["statusCheckRollup"] = [dict(name="commit-check", conclusion="FAILURE")]
            stage(job, issue, self.pr)
            self.assertEqual((job["kind"], job["slot"]), ("fix", "E1"))

    def test_self_requires_fresh_approval_for_unverified_or_different_parents(self):
        self.self_review("review/self")
        self.advance_after_sync()
        self.comparison = dict(status="ahead", behind_by=0)
        self.assertEqual(self.cycle(VERIFIED="false"), "")
        self.git("commit", "--allow-empty", "-qm", "same tree")
        self.pr.update(headRefOid=self.git("rev-parse", "HEAD"), commits=[dict(committedDate="4")])
        self.assertEqual(self.cycle(), "")
        self.pr["comments"].append(dict(self.pr["comments"][0], createdAt="5"))
        self.assertIn("Reviewed-by: self", self.cycle())

    def test_only_one_merge_pinned_to_checked_head(self):
        actions = self.cycle(HUA_MERGE_ONLY_PR="")
        self.assertIn("pr merge 51 --match-head-commit abc", actions)
        self.assertNotIn("pr merge 52", actions)

    def test_merge_first_holds_other_prs_until_closed(self):
        state = self.home / "pro/hua-mina/.hua-dispatch"
        state.mkdir(parents=True, exist_ok=True)
        (state / "merge-first").write_text("52\n")
        actions = self.cycle(HUA_MERGE_ONLY_PR="")
        self.assertIn("pr merge 52", actions)
        self.assertNotIn("pr merge 51", actions)
        actions = self.cycle(HUA_MERGE_ONLY_PR="", FIRST_STATE="MERGED")
        self.assertIn("pr merge 51", actions)

    def test_cannot_merge_without_current_main(self):
        self.comparison = {}
        self.assertEqual(self.cycle(), "")
        self.behind()
        self.pr["mergeStateStatus"] = "UNSTABLE"
        self.assertEqual(self.cycle(DRY_RUN="1"), "")
        self.assertEqual(self.cycle(), "pr update-branch 51\n")

    def test_failed_ci_waits_for_sync_only_while_behind(self):
        self.enterContext(patch("controller.set_label"))
        self.behind()
        self.pr.update(state="OPEN", headRefName="e1/TEST",
                       statusCheckRollup=[dict(name="ci", conclusion="FAILURE")])
        issue = dict(number=42, labels={"in-review"}, body="")
        job = new_task(issue, "E1", "codex", "E2-test")
        with patch("rebase.gh", return_value=self.comparison):
            for status in ("BEHIND", "UNSTABLE"):
                self.pr["mergeStateStatus"] = status
                stage(job, issue, self.pr)
                self.assertEqual(job["state"], "waiting")
        self.pr["mergeStateStatus"] = "CLEAN"
        with patch("rebase.gh", return_value=dict(status="ahead", behind_by=0)):
            stage(job, issue, self.pr)
        self.assertEqual((job["kind"], job["slot"]), ("fix", "E1"))

    def test_sync_waits_for_new_summary_and_preserves_only_reviewed_tree(self):
        self.behind()
        self.assertEqual(self.cycle(SUMMARY="failure"), "pr update-branch 51\n")
        head = self.git("rev-parse", "HEAD")
        self.assertEqual(self.git("rev-parse", "HEAD^1"), self.pr["headRefOid"])
        self.assertEqual(self.git("rev-parse", "HEAD^2"), self.git("rev-parse", "main"))
        self.pr.update(mergeStateStatus="CLEAN", headRefOid=head, commits=[dict(committedDate="3")])
        self.comparison = dict(status="ahead", behind_by=0)
        self.assertEqual(self.cycle(SIGNATURE="failure"), "")
        self.assertEqual(self.cycle(GATE="failure"), "")
        self.assertEqual(self.cycle(SUMMARY="failure"), "")
        self.assertEqual(self.cycle(WAIT_SHA=head), "")
        with patch("rebase.gh", return_value={"tree": {"sha": self.git("rev-parse", "HEAD^{tree}")}}):
            self.assertEqual(decision(self.pr, "E2-test"), "approve")
        self.assertIn(f"pr merge 51 --match-head-commit {head}", self.cycle())
        self.pr["comments"].append(dict(body="/changes E2-test", createdAt="4"))
        self.assertEqual(self.cycle(), "")
        self.pr["comments"].pop()
        self.pr["headRefOid"] = self.commit("extra")
        self.assertEqual(self.cycle(), "")

    def test_update_conflict_notifies_once_and_dispatches_branch_owner(self):
        self.behind()
        actions = self.cycle(CONFLICT="1")
        self.assertIn("pr update-branch 51", actions)
        self.assertIn("pr comment 51", actions)
        self.assertIn("E1-test", actions)
        self.assertNotIn("pr merge", actions)
        self.assertEqual(self.cycle(), "")
        self.pr.update(state="OPEN", headRefName="e1/TEST", statusCheckRollup=[])
        issue = dict(number=42, labels={"in-progress"}, body="")
        job = new_task(issue, "E1", "codex", "E2-test")
        stage(job, issue, self.pr)
        self.assertEqual((job["kind"], job["slot"]), ("fix", "E1"))
        job.update(state="running", pr=51)
        self.pr.update(headRefOid="resolved", isDraft=False, commits=[dict(committedDate="3")])
        with (patch("controller.pull", return_value=self.pr), patch("controller.record"),
              patch("controller.monitor", return_value=dict(code=1, sid="interrupted")),
              patch("controller.store"), patch("controller.set_label")):
            reconcile(job, issue, {"codex": {}}, 1)
        self.assertEqual((job["kind"], job["slot"], job["effort"]), ("review", None, "low"))
        self.pr["comments"].append(dict(body="/changes E2-test", createdAt="4"))
        stage(job, issue, self.pr)
        self.assertEqual((job["kind"], job["slot"], job["effort"]), ("fix", "E1", "high"))
        self.assertIsNone(job["rebase_head"])

    def timeout_update(self, remote):
        record_path(self.pr).parent.mkdir(parents=True)
        tree = self.git("merge-tree", "--write-tree", "main", self.pr["headRefOid"])
        timeout = subprocess.TimeoutExpired("gh pr update-branch", 90)
        with (patch.dict(os.environ, DRY_RUN="0"),
              patch("rebase.run", side_effect=["", tree, "upstream", timeout, ""]) as run,
              patch("rebase.gh", side_effect=[self.comparison, remote]) as gh):
            self.assertFalse(ready(self.pr, "E2-test", "E1-test"))
            gh.assert_called_with("pr", "view", "51", "--json", "headRefOid")
            return [call.args for call in run.call_args_list if call.args[0] == "gh"]

    def test_timeout_with_new_head_waits_for_its_checks(self):
        self.behind()
        self.git("merge", "-q", "--no-edit", "main")
        head = self.git("rev-parse", "HEAD")
        actions = self.timeout_update(dict(headRefOid=head))
        self.assertEqual(actions, [("gh", "pr", "update-branch", "51")])
        self.assertFalse(needs_rebase(self.pr))
        self.pr.update(headRefOid=head, mergeStateStatus="CLEAN", commits=[dict(committedDate="3")])
        self.comparison = dict(status="ahead", behind_by=0)
        self.assertEqual(self.cycle(WAIT_SHA=head), "")
        self.assertIn(f"pr merge 51 --match-head-commit {head}", self.cycle())

    def test_timeout_with_unchanged_head_notifies_once_and_routes_to_owner(self):
        self.behind()
        actions = self.timeout_update(dict(headRefOid=self.pr["headRefOid"]))
        self.assertEqual([args[2] for args in actions], ["update-branch", "comment"])
        self.assertTrue(needs_rebase(self.pr))
        self.assertEqual(self.cycle(), "")
        self.pr.update(state="OPEN", headRefName="e1/TEST", statusCheckRollup=[])
        issue = dict(number=42, labels={"in-progress"}, body="")
        job = new_task(issue, "E5", "codex", "E2-test")
        stage(job, issue, self.pr)
        self.assertEqual((job["kind"], job["slot"]), ("fix", "E1"))

    def test_timeout_with_unknown_head_waits_for_next_view_without_retrying_update(self):
        self.behind()
        actions = self.timeout_update(subprocess.TimeoutExpired("gh pr view", 90))
        self.assertEqual(actions, [("gh", "pr", "update-branch", "51")])
        self.assertFalse(needs_rebase(self.pr))
        actions = self.cycle()
        self.assertIn("pr comment 51", actions)
        self.assertNotIn("pr update-branch", actions)
        self.assertNotIn("pr merge", actions)
        self.assertTrue(needs_rebase(self.pr))
        self.assertEqual(self.cycle(), "")

    def test_resigning_the_same_tree_keeps_approval_but_requires_new_ci(self):
        self.behind()
        self.assertIn("pr update-branch", self.cycle())
        self.pr.update(state="OPEN", headRefName="e1/TEST", mergeStateStatus="CLEAN",
                       headRefOid=self.git("rev-parse", "HEAD"), commits=[dict(committedDate="3")],
                       statusCheckRollup=[dict(name="commit-check", conclusion="FAILURE")])
        issue = dict(number=42, labels={"in-progress"}, body="")
        job = new_task(issue, "E1", "codex", "E2-test")
        tree = self.git("rev-parse", "HEAD^{tree}")
        with patch("rebase.gh", return_value={"tree": {"sha": tree}}):
            stage(job, issue, self.pr)
        self.assertEqual((job["kind"], job["slot"]), ("fix", "E1"))
        # 仅重写提交元数据，模拟作者重签产生的新 SHA。
        self.git("commit", "--amend", "-qm", "resigned")
        head = self.git("rev-parse", "HEAD")
        self.pr.update(headRefOid=head, commits=[dict(committedDate="4")])
        self.comparison = dict(status="ahead", behind_by=0)
        self.assertEqual(self.cycle(WAIT_SHA=head), "")
        self.assertIn(f"pr merge 51 --match-head-commit {head}", self.cycle())

    def test_known_conflict_notifies_without_ci(self):
        self.pr["mergeable"] = "CONFLICTING"
        self.assertEqual(self.cycle(DRY_RUN="1"), "")
        actions = self.cycle(WAIT_SHA=self.pr["headRefOid"])
        self.assertIn("pr comment 51", actions)
        self.assertNotIn("pr merge", actions)

    def test_dirty_head_gets_one_low_rebase_then_original_reviewer_confirmation(self):
        self.pr.update(mergeStateStatus="DIRTY", state="OPEN", isDraft=False,
                       headRefName="e1/TEST", statusCheckRollup=[])
        self.assertIn("pr comment 51", self.cycle(WAIT_SHA="abc"))
        self.assertEqual(self.cycle(), "")
        issue = dict(number=42, labels={"in-progress", "effort/high"}, body="")
        job = new_task(issue, "E5", "codex", "E2-test")
        job.update(pr=51, directory="checkout")
        stage(job, issue, self.pr)
        self.assertEqual((job["kind"], job["slot"], job["effort"]), ("fix", "E1", "low"))
        prompt = command(dict(job, id="E1-test"))[-1]
        self.assertIn("--force-with-lease=refs/heads/e1/TEST:abc", prompt)
        self.assertIn("请原审查人 E2-test 只确认变基结果", prompt)

        job.update(state="running")
        with (patch("controller.pull", return_value=self.pr), patch("controller.record"),
              patch("controller.monitor", return_value=dict(code=0)), patch("controller.store"),
              patch("controller.set_label")):
            for now in (1, 2):
                reconcile(job, issue, {"codex": {}}, now)
                self.assertEqual((job["state"], job["retries"]), ("waiting", 0))
            self.pr.update(headRefOid="def", commits=[dict(committedDate="3")],
                           mergeStateStatus="CLEAN")
            reconcile(job, issue, {"codex": {}}, 3)
        self.assertEqual((job["state"], job["kind"], job["slot"], job["effort"]),
                         ("queued", "review", None, "low"))
        with self.assertRaises(PermissionError):
            command(dict(job, slot="P1", pool="aiproxy"))
        prompt = command(dict(job, slot="E3", id=job["reviewer"], pool="aiproxy"))[-1]
        self.assertIn("/approve E2-test", prompt)
        self.assertIn("engineer-env.sh E3", prompt)
        self.assertIn("已批准的 abc 和变基后的 def", prompt)
        self.assertIn("无需完整复审", prompt)
        self.assertEqual(self.cycle(), "")
        self.pr["comments"].append(dict(body="/approve E2-test", createdAt="4"))
        self.assertIn("pr merge 51 --match-head-commit def", self.cycle())
