"""控制器处理 PR 检查与审查结论。"""

import unittest

from controller import failed_checks, stage


class FailedChecks(unittest.TestCase):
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


if __name__ == "__main__":
    unittest.main()
