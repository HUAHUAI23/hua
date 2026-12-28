"""控制器处理 PR 检查与审查结论。"""

from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from common import read, save
from controller import cycle, failed_checks, reconcile, stage
from policy import new_task, retry
from worker import command, error_kind, execute


class Dispatch(unittest.TestCase):
    def setUp(self):
        state = Path(self.enterContext(tempfile.TemporaryDirectory(dir=Path.cwd())))
        (state / "pools.conf").write_text("codex 2\naiproxy 2\n")
        self.enterContext(patch("controller.STATE", state))
        self.enterContext(patch("common.MODELS", state / "models.conf"))
        self.enterContext(patch("controller.HEALTH", state / "health.json"))
        self.enterContext(patch("controller.slots", return_value={
            f"E{i}": f"E{i}-test" for i in range(1, 5)}))
        self.root = state
        self.enterContext(patch("runtime.ROOT", state))
        self.jobs = self.enterContext(patch("controller.jobs", return_value=[]))
        self.issues = self.enterContext(patch("controller.gh"))
        self.enterContext(patch("controller.recorded_branch", return_value=None))
        self.idle = self.enterContext(patch("controller.idle", return_value=True))
        self.pull = self.enterContext(patch("controller.pull", return_value=dict(comments=[], isDraft=False)))
        self.start = self.enterContext(patch("controller.start"))
        self.enterContext(patch("controller.store"))
        self.enterContext(patch("controller.run"))

    def test_reviewers_rotate_across_cycles_with_only_author_free(self):
        self.idle.side_effect = lambda slot, alert: slot == "E2"
        for number in range(4):
            self.issues.return_value = [dict(number=number, labels=[dict(name="ready")], body="")]
            cycle()
        self.assertEqual([call.args[0]["reviewer"] for call in self.start.call_args_list],
                         ["E1-test", "E3-test", "E4-test", "E1-test"])

    def queue_reviews(self, count):
        issues = []
        self.issues.side_effect = lambda *args: [issue.copy() for issue in issues]
        for number in range(1, count + 1):
            issue = dict(number=number, labels=[dict(name="in-review")], body="")
            issues.append(issue)
            job = new_task(dict(issue, labels=set()), "E2", "codex", "E1-test")
            job.update(kind="review", slot="E1", pr=number + 10, pool=None, sid="old-session", sid_cli="codex")
            self.jobs.return_value.append(job)

    @patch("controller.close_later")
    @patch("rebase.read", return_value={})
    def test_return_routes_to_branch_with_full_instruction(self, read_sync, close):
        self.queue_reviews(1)
        job = self.jobs.return_value[0]
        for state, who in (("queued", "B0-claude"), ("waiting", "E1-test"), ("queued", "E4-other")):
            with self.subTest(state=state, who=who):
                job.update(state=state, kind="review", slot="E1", pool=None, sid="review")
                note = f"/changes {who}\n修复超时"
                self.pull.return_value = dict(number=11, state="OPEN", isDraft=False, headRefName="e2/T-fix",
                                              headRefOid="head", commits=[dict(committedDate="1")],
                                              comments=[dict(createdAt="2", body=note)])
                cycle()
                self.assertEqual((job["kind"], job["slot"], job["review_note"]), ("fix", "E2", note))
                self.assertIn(note, command(dict(job, directory="checkout", id="E2-test"))[-1])

    def test_only_author_pool_dispatches_immediately_to_another_slot(self):
        self.queue_reviews(1)
        (self.root / "pools.conf").write_text("codex 3\naiproxy 0\nagy 0\n")
        self.jobs.return_value[0]["slot"] = "E2"
        with patch("controller.run") as run:
            cycle()
        self.start.assert_called_once()
        job = self.start.call_args.args[0]
        self.assertEqual((job["pool"], job["slot"]), ("codex", "E1"))
        self.assertIn("仅启用作者池", str(run.call_args_list))

    @patch("controller.time.time")
    def test_same_pool_waits_and_requires_another_slot(self, clock):
        self.queue_reviews(1)
        (self.root / "pause-aiproxy").touch()
        clock.side_effect = [100, 220, 221, 222]
        cycle()
        cycle()
        self.idle.side_effect = lambda slot, alert: slot == "E2"
        cycle()
        self.start.assert_not_called()
        self.idle.side_effect = None
        with patch("controller.run") as run, patch("builtins.print") as log:
            cycle()
        job, reviewer = self.start.call_args.args
        self.assertEqual((job["pool"], job["slot"], reviewer), ("codex", "E1", "E1-test"))
        self.assertIn("同池审查（降级）", str(run.call_args_list))
        self.assertIn("同池审查（降级）", str(log.call_args_list))

    @patch("controller.run")
    @patch("controller.time.time", return_value=100)
    def test_long_cooldown_falls_back_without_waiting(self, clock, run):
        self.queue_reviews(1)
        save(self.root / "health.json", dict(codex={}, agy={}, aiproxy=dict(until=2000)))
        cycle()
        self.start.assert_called_once()
        job = self.start.call_args.args[0]
        self.assertEqual((job["pool"], job["slot"]), ("codex", "E1"))

    @patch("controller.time.time")
    def test_cross_pool_recovery_takes_priority_after_cooldown(self, clock):
        self.queue_reviews(1)
        save(self.root / "health.json", dict(codex={}, agy={}, aiproxy=dict(until=2000)))
        clock.side_effect = [1900, 2001]
        cycle()
        self.start.assert_not_called()
        cycle()
        job = self.start.call_args.args[0]
        self.assertEqual(job["pool"], "aiproxy")
        self.assertNotIn("cross_unavailable", job)

    @patch("controller.time.time")
    def test_repeated_quota_probes_preserve_review_wait(self, clock):
        self.queue_reviews(1)
        job = self.jobs.return_value[0]
        path = self.root / "health.json"
        save(path, dict(codex={}, agy={}, aiproxy=dict(probe=True, until=110)))
        clock.return_value = 100
        cycle()
        pause = self.root / "pause-codex"
        pause.touch()
        for now in (110, 1911):
            clock.return_value = now
            cycle()
            self.start.assert_called_once()
            self.start.reset_mock()
            self.assertEqual(job["pool"], "aiproxy")
            health = read(path)
            retry(job, health["aiproxy"], "quota", now + 1, "额度耗尽")
            save(path, health)
        pause.unlink()
        clock.return_value = 3712
        cycle()
        self.start.assert_called_once()
        self.assertEqual((job["pool"], job["slot"]), ("codex", "E1"))
        self.assertEqual(read(path)["aiproxy"]["until"], 3712)

    @patch("controller.time.time")
    def test_recovery_while_slots_busy_restarts_wait(self, clock):
        self.queue_reviews(1)
        clock.side_effect = [100, 1500, 2001]
        pause = self.root / "pause-aiproxy"
        self.idle.return_value = False
        pause.touch()
        cycle()
        self.assertEqual(self.jobs.return_value[0]["cross_unavailable"], 100)
        pause.unlink()
        cycle()
        pause.touch()
        self.idle.return_value = True
        cycle()
        self.start.assert_not_called()
        self.assertEqual(self.jobs.return_value[0]["cross_unavailable"], 2001)

    def test_worker_distinguishes_resume_failure_from_quoted_error(self):
        job = dict(number=42, slot="E1", pool="agy", effort="high", kind="work",
                   directory="checkout", attempt=2, sid="old", reason="续做")
        save(self.root / "test.job", job)
        with (patch("worker.TASKS", self.root), patch("worker.signal.signal"),
              patch("worker.subprocess.Popen") as launch, patch("builtins.print")):
            proc = launch.return_value
            proc.pid = 42
            proc.stdout = ["conversation not found\n"]
            for code, expected in ((1, "missing_session"), (0, "")):
                proc.wait.return_value = code
                execute("test")
                result = read(self.root / "test.result")
                self.assertEqual((result["error"], result["sid_cli"]), (expected, "agy"))

    def test_fix_reassigned_to_another_cli_starts_with_latest_review(self):
        self.issues.return_value = [dict(number=169, labels=[], body="")]
        job = new_task(dict(number=169, labels=set(), body=""), "E1", "aiproxy", "E2-test")
        job.update(kind="fix", pr=308, branch="e1/TEST-fix", sid="old", sid_cli="codex", pool="agy")
        self.jobs.return_value = [job]
        self.pull.return_value = dict(comments=[dict(body="/changes E2-test old"),
                                               dict(body="/changes E2-test 修复超时"),
                                               dict(body="/approve E3-other"), dict(body="收到")])
        (self.root / "pools.conf").write_text("agy 1\n")
        with patch("controller.run", return_value="Gemini Models Weekly 95%\nGemini Models Five Hour 95%"):
            cycle()
        launched, name = self.start.call_args.args
        args = command(dict(launched, id=name, directory="checkout"))
        self.assertNotIn("--conversation", args)
        self.assertIsNone(launched["sid"])
        for text in ("Issue #169", "PR #308", "/changes E2-test 修复超时"):
            self.assertIn(text, args[2])
        self.assertNotIn("/changes E2-test old", args[2])

    def test_metered_pools_keep_reserve_and_pick_model_by_effort(self):
        (self.root / "pools.conf").write_text("agy 1\nclaude 1\n")
        (self.root / "models.conf").write_text("reserve agy 50 40\nreserve claude 20 20\n")
        for claude_used, launched in ((80, False), (79, True)):
            self.issues.return_value = [dict(number=7, labels=[dict(name="ready"), dict(name="effort/medium")], body="")]
            output = dict(agy="Gemini Models Weekly 40%\nGemini Models Five Hour 90%",
                          claude=f"Current session: 5% used\nCurrent week (all models): {claude_used}% used")
            with patch("controller.run", side_effect=lambda *args, **kw: output.get(args[0], "")):
                (self.root / "health.json").unlink(missing_ok=True)
                cycle()
            self.assertEqual(self.start.called, launched)
        job, name = self.start.call_args.args
        args = command(dict(job, id=name, lower="e1", directory="checkout"))
        self.assertEqual((job["pool"], args[0]), ("claude", "claude"))
        self.assertEqual(args[3:7], ["--model", "claude-sonnet-5-6", "--effort", "high"])

    def test_new_task_avoids_slot_awaited_by_queued_fix(self):
        waiting = new_task(dict(number=42, labels=set(), body=""), "E1", "claude", "E2-test")
        waiting.update(kind="fix", pr=52, branch="e1/fix", pool="claude", after=2**40)
        self.jobs.return_value = [waiting]
        self.issues.return_value = [dict(number=42, labels=[], body=""),
                                    dict(number=7, labels=[dict(name="ready")], body="")]
        cycle()
        self.assertEqual([(c.args[0]["number"], c.args[0]["slot"]) for c in self.start.call_args_list], [(7, "E2")])

    def test_new_task_avoids_author_slot_of_pr_in_review(self):
        reviewing = new_task(dict(number=42, labels=set(), body=""), "E1", "codex", "E2-test")
        reviewing.update(kind="review", state="running", slot="E3", pr=52, branch="e1/fix")
        self.jobs.return_value = [reviewing]
        self.issues.return_value = [dict(number=42, labels=[dict(name="in-review")], body=""),
                                    dict(number=7, labels=[dict(name="ready")], body="")]
        with patch("controller.reconcile"):
            cycle()
        self.assertEqual([(c.args[0]["number"], c.args[0]["slot"]) for c in self.start.call_args_list], [(7, "E2")])

    def test_urgent_review_goes_before_lower_issue_number(self):
        (self.root / "pools.conf").write_text("codex 0\naiproxy 1\n")
        self.queue_reviews(2)
        issues = [dict(number=1, labels=[dict(name="in-review")], body="", milestone=dict(title="M2")),
                  dict(number=2, labels=[dict(name="in-review")], body="", milestone=dict(title="M0"))]
        self.issues.side_effect = lambda *args: [issue.copy() for issue in issues]
        cycle()
        self.assertEqual([c.args[0]["number"] for c in self.start.call_args_list], [2])

    def test_review_avoids_slot_awaited_by_queued_fix(self):
        (self.root / "pools.conf").write_text("codex 0\naiproxy 1\n")
        self.queue_reviews(1)
        self.jobs.return_value[0].update(sid=None, sid_cli=None)
        waiting = new_task(dict(number=42, labels=set(), body=""), "E1", "codex", "E2-test")
        waiting.update(kind="fix", pr=52, branch="e1/fix", pool="codex", after=2**40)
        self.jobs.return_value.append(waiting)
        issues = [dict(number=1, labels=[dict(name="in-review")], body=""), dict(number=42, labels=[], body="")]
        self.issues.side_effect = lambda *args: [issue.copy() for issue in issues]
        cycle()
        self.assertEqual([(c.args[0]["number"], c.args[0]["slot"]) for c in self.start.call_args_list], [(1, "E3")])

    def test_fix_moves_to_an_enabled_pool_when_its_pool_is_disabled(self):
        (self.root / "pools.conf").write_text("codex 1\naiproxy 0\n")
        job = new_task(dict(number=101, labels=set(), body=""), "E1", "aiproxy", "E2-test")
        job.update(kind="fix", state="queued", pr=201, branch="e1/fix")
        self.jobs.return_value.append(job)
        self.issues.side_effect = lambda *args: [dict(number=101, labels=[dict(name="in-progress")], body="")]
        with patch("controller.reconcile"):
            cycle()
        self.assertEqual([(c.args[0]["number"], c.args[0]["pool"], c.args[0]["slot"]) for c in self.start.call_args_list],
                         [(101, "codex", "E1")])

    def test_critical_resumed_work_goes_before_ordinary_review(self):
        (self.root / "pools.conf").write_text("codex 0\naiproxy 1\n")
        self.queue_reviews(1)
        resumed = new_task(dict(number=42, labels=set(), body=""), "E1", "aiproxy", "E2-test")
        resumed.update(kind="work", state="queued", slot="E1")
        self.jobs.return_value.append(resumed)
        issues = [dict(number=1, labels=[dict(name="in-review")], body=""),
                  dict(number=42, labels=[dict(name="in-progress"), dict(name="critical-path")], body="")]
        self.issues.side_effect = lambda *args: [issue.copy() for issue in issues]
        with patch("controller.reconcile"):
            cycle()
        self.assertEqual([(c.args[0]["number"], c.args[0]["slot"]) for c in self.start.call_args_list], [(42, "E1")])

    def test_review_waiting_for_cross_pool_holds_new_tasks(self):
        self.queue_reviews(1)
        (self.root / "pause-aiproxy").touch()
        issues = [dict(number=1, labels=[dict(name="in-review")], body=""),
                  dict(number=7, labels=[dict(name="ready")], body="", milestone=dict(title="M2"))]
        self.issues.side_effect = lambda *args: [issue.copy() for issue in issues]
        cycle()
        self.start.assert_not_called()

    def test_crowded_prs_hold_new_tasks_except_m0(self):
        for number in range(101, 108):
            job = new_task(dict(number=number, labels=set(), body=""), "E1", "codex", "E2-test")
            job.update(kind="review", state="waiting", pr=number + 100, branch="e1/fix")
            self.jobs.return_value.append(job)
        issues = [dict(number=n, labels=[dict(name="in-review")], body="") for n in range(101, 108)]
        issues += [dict(number=7, labels=[dict(name="ready")], body="", milestone=dict(title="M2")),
                   dict(number=8, labels=[dict(name="ready")], body="", milestone=dict(title="M0"))]
        self.issues.side_effect = lambda *args: [issue.copy() for issue in issues]
        with patch("controller.reconcile"):
            cycle()
        self.assertEqual([c.args[0]["number"] for c in self.start.call_args_list], [8])

    def test_codex_reserve_stops_new_sessions_at_weekly_floor(self):
        (self.root / "pools.conf").write_text("codex 1\n")
        (self.root / "models.conf").write_text("reserve codex 0 35\n")
        for used, launched in ((65, False), (64, True)):
            self.issues.return_value = [dict(number=7, labels=[dict(name="ready")], body="")]
            output = f"Current session: 0% used\nCurrent week: {used}% used"
            with patch("controller.run", side_effect=lambda *args, **kw: output if args[-1].endswith("codex_quota.py") else ""):
                (self.root / "health.json").unlink(missing_ok=True)
                cycle()
            self.assertEqual(self.start.called, launched)

    def test_quota_switch_from_aiproxy_to_codex_keeps_session(self):
        self.issues.return_value = [dict(number=42, labels=[], body="")]
        job = new_task(dict(number=42, labels=set(), body=""), "E1", "aiproxy", "E2-test")
        job.update(sid="thread", sid_cli="codex")
        retry(job, {}, "quota", 1, "额度耗尽")
        self.jobs.return_value = [job]
        cycle()
        launched, name = self.start.call_args.args
        args = command(dict(launched, id=name, directory="checkout"))
        self.assertEqual(args[:3], ["codex", "exec", "resume"])
        self.assertIn("thread", args)

    def test_same_reviewer_runs_in_parallel_away_from_busy_slot(self):
        self.queue_reviews(3)
        self.idle.side_effect = lambda slot, alert: slot in ("E3", "E4")
        cycle()
        self.assertEqual(self.start.call_count, 2)
        for call, slot in zip(self.start.call_args_list, ("E3", "E4")):
            job, name = call.args
            self.assertEqual((name, job["slot"], job["pool"]), ("E1-test", slot, "aiproxy"))
            self.assertIsNone(job["sid"])
            prompt = command(dict(job, directory="checkout"))[-1]
            self.assertIn("/approve E1-test", prompt)
            self.assertIn(f"engineer-env.sh {slot}", prompt)

    def test_review_resumes_in_same_engineering_slot(self):
        self.queue_reviews(2)
        self.idle.side_effect = lambda slot, alert: slot in ("E2", "E4")
        self.jobs.return_value[0]["slot"] = "E4"
        cycle()
        first, second = [call.args[0] for call in self.start.call_args_list]
        self.assertEqual((first["slot"], first["sid"]), ("E4", "old-session"))
        prompt = command(dict(first, directory="checkout"))[-1]
        self.assertIn("/changes E1-test", prompt)
        self.assertIn("engineer-env.sh E4", prompt)
        self.assertEqual((second["slot"], second["sid"]), ("E2", None))

    def test_review_waits_for_engineering_slot_and_drops_clone_session(self):
        self.queue_reviews(1)
        job = self.jobs.return_value[0]
        job["slot"] = "P1"
        for slot in ("P1", "P2", "P3", "P4", "P5"):
            (self.root / slot / "hua/.git").mkdir(parents=True)
        self.idle.side_effect = lambda slot, alert: slot.startswith("P")
        cycle()
        self.start.assert_not_called()
        self.idle.side_effect = lambda slot, alert: slot == "E3"
        cycle()
        self.start.assert_called_once_with(job, "E1-test")
        self.assertEqual((job["slot"], job["sid"]), ("E3", None))

    def test_worker_rejects_old_clone_review_before_launch(self):
        self.queue_reviews(1)
        for pool in ("codex", "aiproxy", "agy"):
            job = dict(self.jobs.return_value[0], slot="P1", pool=pool, directory="clone")
            with self.subTest(pool=pool), self.assertRaises(PermissionError):
                command(job)

    def test_running_and_manual_slots_skip_untracked_process_scan(self):
        self.queue_reviews(2)
        self.jobs.return_value[0].update(slot="E3", state="running", pool="aiproxy")
        self.jobs.return_value[1].update(slot="E4", state="manual")
        with patch("controller.reconcile"):
            cycle()
        self.assertEqual([call.args[0] for call in self.idle.call_args_list], ["E1", "E2"])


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

    def test_running_build_defers_previous_ci_failure_but_not_signature_failure(self):
        checks = [
            dict(name="ci", startedAt="2", conclusion="FAILURE"),
            dict(name="ci-build", startedAt="1", conclusion="CANCELLED"),
            dict(name="ci-build", startedAt="3", status="IN_PROGRESS", conclusion=""),
            dict(name="commit-check", conclusion="FAILURE"),
        ]
        pr = dict(statusCheckRollup=checks)
        self.assertEqual(failed_checks(pr), {"commit-check"})
        checks[2].update(status="COMPLETED", conclusion="SUCCESS")
        self.assertEqual(failed_checks(pr), {"commit-check"})
        checks.append(dict(name="ci", startedAt="4", conclusion="FAILURE"))
        self.assertEqual(failed_checks(pr), {"ci", "commit-check"})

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

    def finish_session(self):
        self.job.update(state="running", directory="checkout")
        self.pr["isDraft"] = False
        with (patch("controller.monitor", return_value=dict(code=0)),
              patch("controller.record"), patch("controller.store"),
              patch("controller.pull", return_value=self.pr),
              patch("controller.run", return_value="")):
            reconcile(self.job, self.issue, {self.job["pool"]: {}}, 10)

    @patch("controller.gh", return_value=dict(comments=[dict(body="已完成 #155")]))
    def test_work_on_existing_draft_goes_to_review_when_ready(self, gh):
        self.job.update(kind="work", head="draft", slot="E1")
        self.pr.update(body="Reviewed-by: E3-codex", comments=[], statusCheckRollup=[
            dict(name="ci", startedAt="1", conclusion="FAILURE"),
            dict(name="ci-build", startedAt="2", status="IN_PROGRESS"),
        ])
        self.finish_session()
        gh.assert_called_once_with("issue", "view", "110", "--json", "comments")
        self.assertEqual((self.job["kind"], self.job["state"], self.job["retries"]), ("review", "queued", 0))
        self.assertEqual(self.issue["labels"], {"in-review"})

    def test_missing_conversation_requeues_even_at_retry_limit(self):
        self.job.update(kind="fix", state="running", retries=2, sid_cli="agy")
        message = "Error: conversation not found"
        self.assertEqual(error_kind(message), "")
        result = dict(code=1, sid="review-session", sid_cli="agy", error=error_kind(message, resuming=True))
        with (patch("controller.monitor", return_value=result), patch("controller.record"),
              patch("controller.store"), patch("controller.pull") as pull):
            reconcile(self.job, self.issue, {"agy": {}}, 10)
        pull.assert_not_called()
        self.assertEqual((self.job["state"], self.job["after"], self.job["retries"]), ("queued", 0, 2))
        self.assertIsNone(self.job["sid"])
        self.assertIsNone(self.job["sid_cli"])

    def test_retry_already_at_pushed_head_returns_to_reviewer(self):
        self.job.update(kind="fix", head="ee13e29a", retries=2)
        self.pr.update(headRefOid="ee13e29a", commits=[dict(committedDate="03:06")],
                       comments=[dict(createdAt="02:26", body="/changes E3-codex"),
                                 dict(createdAt="03:05", body="/changes E4-other")])
        self.finish_session()
        self.assertEqual((self.job["state"], self.job["kind"], self.job["slot"]),
                         ("queued", "review", None))

    def test_author_requests_review_after_supplying_evidence_on_same_commit(self):
        self.pr.update(author=dict(login="team"), statusCheckRollup=[dict(name="ci", conclusion="SUCCESS")])
        stage(self.job, self.issue, self.pr)
        self.pr["comments"].append(dict(createdAt="3", author=self.pr["author"],
                                        body="请 E3-codex 复审 #155。三平台验收均已通过，无新增代码改动。"))
        self.finish_session()
        self.assertEqual((self.job["kind"], self.job["state"], self.job["retries"]), ("review", "queued", 0))
        self.assertEqual(self.issue["labels"], {"in-review"})
        # 复审仍需新的审查结论，不能复用此前的 /changes。
        self.job.update(pool="agy", slot="E3")
        self.finish_session()
        self.assertEqual(self.job["reason"], "缺少审查结论")
        self.pr["comments"].append(dict(createdAt="4", body="/changes E3-codex"))
        self.finish_session()
        self.assertEqual((self.job["kind"], self.job["fix_for"]), ("fix", "changes"))

    def test_review_request_does_not_override_b0_or_count_for_another_reviewer(self):
        self.pr["author"] = dict(login="team")
        for who, login, target in (("B0-test", "team", "E3-codex"), ("E3-codex", "other", "E3-codex"),
                                   ("E3-codex", "team", "E4-other")):
            with self.subTest(who=who, login=login, target=target):
                self.pr["comments"] = [dict(createdAt="2", body=f"/changes {who}"),
                                       dict(createdAt="3", author=dict(login=login), body=f"请 {target} 复审")]
                stage(self.job, self.issue, self.pr)
                self.assertEqual((self.job["kind"], self.job["fix_for"]), ("fix", "changes"))

    def test_fix_needs_commit_after_latest_return_including_b0(self):
        stage(self.job, self.issue, self.pr)
        self.pr.update(headRefOid="new", commits=[dict(committedDate="3")])
        self.pr["comments"].append(dict(createdAt="4", body="/changes B0-claude"))
        self.finish_session()
        self.assertEqual((self.job["kind"], self.job["retries"], self.job["reason"]),
                         ("fix", 1, "修复尚未推送"))

    def test_ci_fix_still_needs_new_head_after_previous_review_fix(self):
        self.pr.update(commits=[dict(committedDate="3")],
                       statusCheckRollup=[dict(name="ci", conclusion="FAILURE")])
        stage(self.job, self.issue, self.pr)
        self.finish_session()
        self.assertEqual((self.job["kind"], self.job["retries"]), ("fix", 1))

    def test_approved_fix_with_ci_rerun_waits_on_same_head(self):
        self.pr.update(comments=[dict(createdAt="2", body="/approve E3-codex")],
                       baseRefName="main", mergeStateStatus="UNSTABLE",
                       statusCheckRollup=[dict(name="ci", startedAt="1", conclusion="FAILURE")])
        with patch("controller.compare_main", return_value=dict(behind_by=0)):
            stage(self.job, self.issue, self.pr)
        self.assertEqual(self.job["fix_for"], "checks")
        self.pr["statusCheckRollup"].append(dict(name="ci-build", status="QUEUED"))
        self.finish_session()
        self.assertEqual((self.job["state"], self.job["retries"]), ("waiting", 0))
        self.assertEqual(self.issue["labels"], {"in-review"})

    def test_running_build_replaces_queued_ci_fix_with_review(self):
        self.pr.update(comments=[], isDraft=False,
                       statusCheckRollup=[dict(name="ci", startedAt="1", conclusion="FAILURE")])
        stage(self.job, self.issue, self.pr)
        self.pr["statusCheckRollup"].append(dict(name="ci-build", startedAt="2", status="IN_PROGRESS"))
        with (patch("controller.pull", return_value=self.pr), patch("controller.store"),
              patch("controller.run")):
            reconcile(self.job, self.issue, {}, 10)
        self.assertEqual((self.job["kind"], self.job["state"]), ("review", "queued"))

    def test_green_ci_with_only_missing_approval_goes_to_review(self):
        self.job.update(kind="fix", fix_for="checks", head="current")
        self.pr.update(comments=[], statusCheckRollup=[
            dict(name="ci", conclusion="SUCCESS"), dict(name="commit-check", conclusion="SUCCESS"),
            dict(name="review-gate", conclusion="SUCCESS"),
            dict(context="review-gate", state="FAILURE"),
        ])
        self.finish_session()
        self.assertEqual((self.job["kind"], self.job["state"], self.job["retries"]), ("review", "queued", 0))
        self.assertEqual(self.issue["labels"], {"in-review"})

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


class OverviewSchedule(unittest.TestCase):
    def setUp(self):
        self.github = self.enterContext(patch("controller.gh", return_value=[{"workflow_runs": []}]))

    @patch("controller.run", return_value="")
    def test_nightly_failures_alert_once_per_run(self, run):
        from controller import maintenance

        def completed(number, conclusion):
            return dict(id=number, conclusion=conclusion,
                        html_url=f"https://github.com/HUAHUAI23/hua/actions/runs/{number}")

        with tempfile.TemporaryDirectory() as directory, patch("controller.STATE", Path(directory)), \
                patch("controller.LOGS", Path(directory)), patch.dict("os.environ"):
            maintenance(only=42)
            self.github.assert_not_called()
            log = Path(directory) / "b0-alerts.log"
            maintenance()
            self.github.assert_called_once_with(
                "api", "--paginate", "--slurp",
                "repos/{owner}/{repo}/actions/workflows/hua-full-checks.yml/runs"
                "?event=schedule&status=completed&per_page=100")
            self.github.return_value = [
                {"workflow_runs": [completed(5, "success"), completed(4, "cancelled"), completed(3, "skipped")]},
            ]
            maintenance()
            self.assertFalse(log.exists())
            self.github.return_value = [
                {"workflow_runs": [completed(5, "success"), completed(2, "failure")]},
                {"workflow_runs": [completed(1, "timed_out")]},
            ]
            maintenance()
            maintenance()
            self.github.return_value[0]["workflow_runs"].insert(0, completed(6, "startup_failure"))
            maintenance()
            self.assertEqual([line[20:] for line in log.read_text().splitlines()], [
                f"B0 待办：夜间全量检查失败 https://github.com/HUAHUAI23/hua/actions/runs/{number}"
                for number in (2, 1, 6)])

    @patch("controller.traceback.print_exc")
    @patch("controller.run", return_value="")
    def test_nightly_query_failure_does_not_block_reports(self, run, log):
        from controller import maintenance

        self.github.side_effect = OSError("unavailable")
        with tempfile.TemporaryDirectory() as directory, patch("controller.STATE", Path(directory)):
            maintenance()
            log.assert_called_once()
            self.assertTrue((Path(directory) / "reported").exists())

    @patch("controller.traceback.print_exc")
    @patch("controller.run")
    @patch("controller.dt")
    def test_retry_project_independently_of_daily_report(self, clock, run, log):
        import datetime as dt
        from pathlib import Path
        from tempfile import TemporaryDirectory

        from controller import maintenance

        calls = []

        def execute(path, *args, **kwargs):
            calls.append((path.name, *args))
            if args == ("--project",) and calls.count((path.name, *args)) == 1:
                raise OSError("project unavailable")
            return ""

        run.side_effect = execute
        now = dt.datetime(2026, 12, 17, 10, tzinfo=dt.UTC)
        clock.datetime.now.return_value = now
        with TemporaryDirectory() as directory, patch("controller.STATE", Path(directory)):
            maintenance()
            log.assert_called_once()
            self.assertFalse((Path(directory) / "overview-hour").exists())
            self.assertTrue((Path(directory) / "reported").exists())
            maintenance()
            maintenance()
            self.assertEqual(calls.count(("progress-report.sh", "--project")), 2)
            clock.datetime.now.return_value = now + dt.timedelta(hours=1)
            maintenance()
        self.assertEqual(calls.count(("progress-report.sh", "--project")), 3)
        self.assertEqual(calls.count(("progress-report.sh",)), 1)
        self.assertEqual(calls.count(("sync-plan.py",)), 1)

    @patch("controller.traceback.print_exc")
    @patch("controller.run")
    @patch("controller.dt")
    def test_status_after_nine_beijing_retries_until_success(self, clock, run, log):
        import datetime as dt
        from pathlib import Path
        from tempfile import TemporaryDirectory

        from controller import maintenance

        attempts = []

        def execute(path, *args, **kwargs):
            if args == ("--status",):
                attempts.append(path.name)
                if len(attempts) == 1:
                    raise OSError("status unavailable")
            return ""

        run.side_effect = execute
        nine = dt.datetime(2026, 12, 17, 1, tzinfo=dt.UTC)
        with TemporaryDirectory() as directory, patch("controller.STATE", Path(directory)):
            clock.datetime.now.return_value = nine - dt.timedelta(seconds=1)
            maintenance()
            self.assertFalse(attempts)
            clock.datetime.now.return_value = nine
            maintenance()
            log.assert_called_once()
            self.assertEqual(len(attempts), 1)
            maintenance()
            maintenance()
            self.assertEqual(attempts, ["progress-report.sh"] * 2)
            clock.datetime.now.return_value = nine + dt.timedelta(days=1)
            maintenance()
            self.assertEqual(len(attempts), 3)


class ReviewTier(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch("rebase.read", return_value={}))
        self.issue = dict(number=42, labels={"in-review", "review/self"}, body="")
        self.job = new_task(self.issue, "E1", "codex", "E3-test")
        self.job.update(pr=51, state="running", directory="checkout", id="E1-test", lower="e1")
        author = dict(login="team")
        self.pr = dict(number=51, state="OPEN", isDraft=False, author=author,
                       headRefName="e1/TEST-demo", headRefOid="new", commits=[dict(committedDate="1")],
                       comments=[dict(body="/approve self\n检查了验收项", author=author, createdAt="2")],
                       body="Reviewed-by: E3-test\r\n", statusCheckRollup=[])

    @patch("controller.store")
    @patch("controller.pull")
    def test_relabel_while_waiting_dispatches_cross_review(self, pull, store):
        pull.return_value = self.pr
        stage(self.job, self.issue, self.pr)
        self.assertEqual((self.job["kind"], self.job["state"]), ("work", "waiting"))
        self.issue["labels"] = {"in-review", "review/cross"}
        reconcile(self.job, self.issue, {}, 3)
        self.assertEqual((self.job["kind"], self.job["state"], self.job["slot"]), ("review", "queued", None))
        self.assertEqual(self.job["original"], "codex")
        store.assert_called_once_with(self.job)

    def test_no_label_or_conflicting_labels_ignore_self_vote(self):
        for labels in ({"in-review"}, {"in-review", "review/self", "review/cross"}):
            with self.subTest(labels=labels):
                job = self.job.copy()
                stage(job, dict(self.issue, labels=labels), self.pr)
                self.assertEqual((job["kind"], job["slot"]), ("review", None))

    @patch("controller.set_label")
    def test_missing_or_outdated_self_vote_returns_to_author(self, _):
        self.job["author"] = "E5"
        for comments in ([], [dict(self.pr["comments"][0], author=None)], [dict(self.pr["comments"][0], createdAt="0")],
                         [dict(self.pr["comments"][0], author=dict(login="other"))]):
            stage(self.job, self.issue, dict(self.pr, comments=comments))
            self.assertEqual((self.job["kind"], self.job["slot"], self.job["state"]), ("work", "E1", "queued"))
            self.assertIn("/approve self", self.job["reason"])

    @patch("controller.set_label")
    def test_work_resume_and_ci_fix_request_self_review(self, _):
        prompt = command(self.job)[-1]
        self.assertIn("开 PR 前自审", prompt)
        self.assertIn("检查项与实际运行的检查", prompt)
        self.assertIn("Reviewed-by: E3-test", prompt)
        self.assertIn("/approve self", command(dict(self.job, sid="session", reason="恢复"))[-1])
        with patch("controller.compare_main", return_value=dict(behind_by=0)):
            stage(self.job, self.issue, dict(self.pr, baseRefName="main", mergeStateStatus="CLEAN",
                                             statusCheckRollup=[dict(name="ci", conclusion="FAILURE")]))
        self.assertEqual((self.job["kind"], self.job["slot"]), ("fix", "E1"))
        self.assertIn("/approve self", command(self.job)[-1])
        self.assertNotIn("请 E3-test 复审", command(self.job)[-1])
        rebase = command(dict(self.job, rebase_head="new"))[-1]
        self.assertNotIn("请原审查人", rebase)
        self.assertIn("/approve self", rebase)
        for text in (prompt, command(self.job)[-1], rebase, command(dict(self.job, self_review=False))[-1]):
            self.assertIn("只有 B0 在拆任务时可以添加 review/self", text)
            self.assertIn("不得添加或修改审查等级标签", text)

    @patch("controller.set_label")
    def test_self_fix_retry_uses_latest_return_even_when_head_already_recorded(self, _):
        self.pr["comments"].append(dict(body="/changes E4-test", createdAt="3"))
        stage(self.job, self.issue, self.pr)
        self.assertEqual(self.job["fix_for"], "changes")
        self.job.update(state="running")
        self.pr["commits"].append(dict(committedDate="4"))
        with (patch("controller.pull", return_value=self.pr), patch("controller.record"),
              patch("controller.monitor", return_value=dict(code=0)), patch("controller.store"),
              patch("controller.run", return_value="")):
            reconcile(self.job, self.issue, {"codex": {}}, 5)
            self.assertIn("/approve self", self.job["reason"])
            self.job.update(state="running")
            self.pr["comments"].append(dict(self.pr["comments"][0], createdAt="6"))
            reconcile(self.job, self.issue, {"codex": {}}, 7)
            self.assertEqual(self.job["state"], "waiting")


if __name__ == "__main__":
    unittest.main()
