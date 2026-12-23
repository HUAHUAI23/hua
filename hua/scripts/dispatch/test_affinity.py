"""分支归属在重新就绪和重试时保持一致。"""

import unittest
from unittest.mock import patch

import controller
from policy import new_task


class BranchAffinity(unittest.TestCase):
    def setUp(self):
        self.issue = dict(number=156, labels=set(), title="[TSK-3c] 恢复", body="参考 e5/OTHER-1-demo")
        self.branch = "e6/TSK-3c-video-recovery"
        self.tasks = []
        self.busy = True

        def github(*args):
            if args[:2] == ("issue", "list"):
                return [dict(self.issue, labels=[dict(name="ready")])]
            self.assertEqual(args[:3], ("issue", "view", "156"))
            return dict(comments=[dict(body=f"分支{self.branch}。"), dict(body="参考 e5/OTHER-1-demo")])

        for name in ("STATE", "read", "limits", "jobs", "slots", "gh", "idle", "start",
                     "store", "save", "set_label", "cleanup", "paused"):
            mock = patch.object(controller, name)
            mock.start()
            self.addCleanup(mock.stop)
        # 不读取本机正在使用的 models.conf。
        config = patch.object(controller, "model_config", return_value=({}, {}))
        config.start()
        self.addCleanup(config.stop)
        (controller.STATE / "reset-codex").exists.return_value = False
        controller.read.return_value = {"codex": {}}
        controller.limits.side_effect = lambda _: {"codex": 1}
        controller.jobs.return_value = self.tasks
        controller.slots.return_value = {"E5": "E5-test", "E6": "E6-test"}
        controller.gh.side_effect = github
        controller.idle.side_effect = lambda slot, alert: slot != "E6" or not self.busy
        controller.paused.return_value = False

    def test_ready_after_unblock_waits_for_branch_owner(self):
        self.tasks.append(dict(number=156, state="blocked", slot="E5"))
        controller.cycle()
        controller.start.assert_not_called()
        controller.store.assert_not_called()
        self.busy = False
        controller.cycle()
        job, name = controller.start.call_args.args
        self.assertEqual((job["slot"], job["author"], name), ("E6", "E6", "E6-test"))
        self.assertEqual(job["reviewer"], "E5-test")

    def test_queued_work_and_cached_fix_drop_wrong_slot_session(self):
        for kind in ("work", "fix"):
            with self.subTest(kind=kind):
                job = new_task(self.issue, "E5", "codex", "E6-test")
                job.update(kind=kind, sid="wrong-slot")
                if kind == "fix":
                    job["branch"] = self.branch
                self.tasks[:] = [job]
                controller.cycle()
                controller.start.assert_not_called()
                self.assertEqual((job["state"], job["slot"], job["sid"]), ("queued", "E6", None))
