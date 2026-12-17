"""控制器处理 PR 检查与审查结论。"""

from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from controller import cycle, failed_checks, reconcile, stage
from policy import new_task, retry
from worker import command


class Dispatch(unittest.TestCase):
    def setUp(self):
        state = Path(self.enterContext(tempfile.TemporaryDirectory(dir=Path.cwd())))
        (state / "pools.conf").write_text("codex 2\naiproxy 2\n")
        self.enterContext(patch("controller.STATE", state))
        self.enterContext(patch("controller.HEALTH", state / "health.json"))
        self.enterContext(patch("controller.slots", return_value={
            f"E{i}": f"E{i}-test" for i in range(1, 5)}))
        self.jobs = self.enterContext(patch("controller.jobs", return_value=[]))
        self.issues = self.enterContext(patch("controller.gh"))
        self.enterContext(patch("controller.recorded_branch", return_value=None))
        self.idle = self.enterContext(patch("controller.idle", return_value=True))
        self.start = self.enterContext(patch("controller.start"))
        self.enterContext(patch("controller.store"))
        self.enterContext(patch("controller.run"))

    def test_reviewers_rotate_across_cycles_with_only_author_free(self):
        self.idle.side_effect = lambda slot: slot == "E2"
        for number in range(4):
            self.issues.return_value = [dict(number=number, labels=[dict(name="ready")], body="")]
            cycle()
        self.assertEqual([call.args[0]["reviewer"] for call in self.start.call_args_list],
                         ["E1-test", "E3-test", "E4-test", "E1-test"])


class FailedChecks(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch("rebase.read", return_value={}))

    def test_newer_success_supersedes_old_failure_and_cancellation(self):
        pr = {"statusCheckRollup": [
            {"name": "ci", "startedAt": "2026-12-16T16:13:08Z",
             "completedAt": "2026-12-16T16:13:11Z", "conclusion": "FAILURE"},
            {"name": "ci-build", "startedAt": "2026-12-16T16:01:38Z",
             "completedAt": "2026-12-16T16:13:05Z", "conclusion": "CANCELLED"},
            {"name": "ci-build", "startedAt": "2026-12-16T16:13:07Z",
             "completedAt": "2026-12-16T16:24:19Z", "conclusion": "SUCCESS"},
            {"name": "ci", "startedAt": "2026-12-16T16:26:13Z",
             "completedAt": "2026-12-16T16:26:18Z", "conclusion": "SUCCESS"},
        ]}

        self.assertEqual(failed_checks(pr), set())

    def test_latest_failure_remains_a_failure(self):
        pr = {"statusCheckRollup": [
            {"name": "ci", "startedAt": "2026-12-16T16:13:08Z",
             "completedAt": "2026-12-16T16:13:11Z", "conclusion": "SUCCESS"},
            {"name": "ci", "startedAt": "2026-12-16T16:26:13Z",
             "completedAt": "2026-12-16T16:26:18Z", "conclusion": "FAILURE"},
        ]}

        self.assertEqual(failed_checks(pr), {"ci"})

    def test_approved_pr_does_not_return_to_fix_for_superseded_failure(self):
        pr = {
            "number": 155,
            "state": "OPEN",
            "isDraft": False,
            "headRefOid": "current",
            "commits": [{"committedDate": "2026-12-16T16:25:00Z"}],
            "comments": [{"body": "/approve E2-codex", "createdAt": "2026-12-16T16:27:00Z"}],
            "statusCheckRollup": [
                {"name": "ci", "startedAt": "2026-12-16T16:13:08Z",
                 "completedAt": "2026-12-16T16:13:11Z", "conclusion": "FAILURE"},
                {"name": "ci", "startedAt": "2026-12-16T16:26:13Z",
                 "completedAt": "2026-12-16T16:26:18Z", "conclusion": "SUCCESS"},
            ],
        }
        job = {"number": 155, "reviewer": "E2-codex", "head": "old",
               "kind": "review", "state": "running"}
        issue = {"number": 110, "labels": {"in-review"}}

        stage(job, issue, pr)

        self.assertEqual(job["state"], "waiting")
        self.assertEqual(job["kind"], "review")
        self.assertEqual(job["head"], "current")


class FixSlot(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch("rebase.read", return_value={}))
        self.issue = dict(number=110, labels={"in-progress"}, body="")
        self.job = new_task(self.issue, "E5", "aiproxy", "E3-codex")
        self.job.update(pr=155, kind="review", slot="E3", pool="agy", sid="review-session")
        self.pr = dict(number=155, state="OPEN", headRefName="e1/DISPATCH-0-runner",
                       headRefOid="current", commits=[dict(committedDate="1")],
                       comments=[dict(createdAt="2", body="/changes E3-codex")], statusCheckRollup=[])

    def finish_fix(self):
        self.job.update(state="running", directory="checkout")
        self.pr["isDraft"] = False
        with (patch("controller.monitor", return_value=dict(code=0)),
              patch("controller.record"), patch("controller.store"),
              patch("controller.pull", return_value=self.pr),
              patch("controller.run", return_value="")):
            reconcile(self.job, self.issue, {self.job["pool"]: {}}, 10)

    def test_retry_already_at_pushed_head_returns_to_reviewer(self):
        self.job.update(kind="fix", head="ee13e29a", retries=2)
        self.pr.update(headRefOid="ee13e29a", commits=[dict(committedDate="03:06")],
                       comments=[dict(createdAt="02:26", body="/changes E3-codex"),
                                 dict(createdAt="03:07", body="/changes E4-other")])
        self.finish_fix()
        self.assertEqual((self.job["state"], self.job["kind"], self.job["slot"]),
                         ("queued", "review", "E3"))

    def test_fix_needs_commit_after_latest_return_including_b0(self):
        stage(self.job, self.issue, self.pr)
        self.pr.update(headRefOid="new", commits=[dict(committedDate="3")])
        self.pr["comments"].append(dict(createdAt="4", body="/changes B0-claude"))
        self.finish_fix()
        self.assertEqual((self.job["kind"], self.job["retries"], self.job["reason"]),
                         ("fix", 1, "修复尚未推送"))

    def test_ci_fix_still_needs_new_head_after_previous_review_fix(self):
        self.pr.update(commits=[dict(committedDate="3")],
                       statusCheckRollup=[dict(name="ci", conclusion="FAILURE")])
        stage(self.job, self.issue, self.pr)
        self.finish_fix()
        self.assertEqual((self.job["kind"], self.job["retries"]), ("fix", 1))

    def test_changes_follow_branch_even_after_pool_switch(self):
        stage(self.job, self.issue, self.pr)
        self.assertEqual((self.job["kind"], self.job["slot"], self.job["pool"]), ("fix", "E1", "aiproxy"))
        self.assertIsNone(self.job["sid"])
        retry(self.job, {}, "quota", 1, "额度耗尽")
        self.job.update(pool="codex", id="E1-test", directory="checkout")
        prompt = command(self.job)[-1]
        self.assertIn("e1/DISPATCH-0-runner", prompt)
        self.assertIn("engineer-env.sh E1", prompt)

    def test_failed_ci_uses_branch_owner(self):
        self.pr.update(headRefName="e7/TEST-1", comments=[],
                       statusCheckRollup=[dict(name="ci", conclusion="FAILURE")])
        stage(self.job, self.issue, self.pr)
        self.assertEqual((self.job["kind"], self.job["slot"]), ("fix", "E7"))

    def test_unknown_branch_prefix_blocks_dispatch(self):
        self.pr["headRefName"] = "e10/TEST-1"
        with patch("controller.block") as block:
            stage(self.job, self.issue, self.pr)
            block.assert_called_once_with(self.job, self.issue)
        self.assertIn("e10/TEST-1", self.job["reason"])


if __name__ == "__main__":
    unittest.main()
