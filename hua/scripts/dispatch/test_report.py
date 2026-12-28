"""工程总览与日报使用相同的计划和 GitHub 统计。"""

import datetime as dt
import subprocess
import unittest
from unittest.mock import patch

from policy import rejections
from report import efficiency, latest_packages, overview, report


class Overview(unittest.TestCase):
    def render(self, issues):
        now = dt.datetime(2026, 12, 17, 18, tzinfo=dt.UTC)
        plan = {"overall": "约 35%", "milestones": {
            "M1": {"name": "画一只猫（试用）", "eta": "约 12-20"},
            "M3": {"name": "导演", "eta": "待拆分"},
        }}
        milestones = [
            dict(title="M3", closed_issues=0, open_issues=0, due_on=None),
            dict(title="M1", closed_issues=3, open_issues=7, due_on="2026-12-21T00:00:00Z"),
        ]
        return overview(now, plan, milestones, issues, dict(codex=2, aiproxy=3, agy=2))

    def test_plan_and_daily_progress(self):
        summary, body = self.render([])
        self.assertEqual(summary, "整体约 35% · M1 画一只猫 30%（预计 12-20）")
        self.assertIn("12-18 02:00（北京时间）", body)
        self.assertIn("画一只猫（试用） | `███░░░░░░░` 30% | 3 / 10 | 12-21 | 约 12-20", body)
        self.assertIn("导演 | 未拆分 | — | 未设置 | 待拆分", body)
        self.assertIn("暂无待拍板事项", body)
        self.assertIn("codex 2、aiproxy 3、agy 2", body)
        self.assertIn("/issues/116", body)
        with patch("report.TASKS") as tasks:
            tasks.__truediv__.return_value.exists.return_value = False
            daily = report(dt.date(2026, 12, 17), body, [])
        self.assertTrue(daily.startswith(body))
        self.assertIn("累计 token 用量", daily)

    def test_efficiency_flags_repeated_fixes_and_large_sessions(self):
        def row(number, kind, millions, end=90_000):
            return dict(number=number, kind=kind, tokens=str(millions * 1_000_000), end=str(end))
        rows = [row("7", "fix", 1)] * 4 + [row("8", "work", 25), row("8", "review", 1), row("9", "work", 99, end=10)]
        lines = "\n".join(efficiency(rows, 100_000))
        self.assertIn("返工 4 次 · 4M", lines)
        self.assertIn("返工 4 次以上：#7（4 次）", lines)
        self.assertIn("超过 20M：#8（25M）", lines)
        self.assertNotIn("#9", lines)
        self.assertEqual(efficiency([], 0), ["最近 24 小时没有结束的会话。"])

    def test_rejections_count_only_verdicts(self):
        bodies = ["/changes E1-a 甲", "说明 /changes", "/approve E1-a", "/changes E1-a 乙"]
        self.assertEqual(rejections(dict(comments=[dict(body=b) for b in bodies])), 2)

    def test_open_issues_and_rolling_merge_count(self):
        issues = [dict(state="open", labels=[{"name": name}])
                  for name in ("ready", "ready", "in-review", "in-progress", "blocked")]
        decision = dict(state="open", number=42, title="确认排期", labels=[{"name": "owner-decision"}])
        issues += [decision, dict(decision, state="closed"), dict(decision, pull_request={})]
        issues += [dict(pull_request={"merged_at": stamp}) for stamp in
                   ("2026-12-16T17:59:59Z", "2026-12-16T18:00:00Z", "2026-12-17T17:59:59Z", None)]
        _, body = self.render(issues)
        self.assertEqual(body.count("确认排期"), 1)
        self.assertIn("/issues/42", body)
        self.assertIn("近 24 小时合并 **2** 个 PR", body)
        self.assertIn("审查中 **1** · 开发中 **1** · 排队待派 **2** · 卡住 **1**", body)

    def test_spec_phase_milestone_shows_note_without_bar_or_percent(self):
        now = dt.datetime(2026, 12, 17, 18, tzinfo=dt.UTC)
        plan = {"overall": "约 40%", "milestones": {
            "M1": {"name": "画一只猫（试用）", "eta": "约 12-20"},
            "M3": {"name": "导演", "eta": "M2 中期拆分", "phase": "spec",
                   "note": "规格 5/5 已完成，实现任务未拆分"},
        }}
        milestones = [
            dict(title="M1", closed_issues=3, open_issues=7, due_on="2026-12-21T00:00:00Z"),
            dict(title="M3", closed_issues=5, open_issues=0, due_on=None),
        ]
        summary, body = overview(now, plan, milestones, [], dict(codex=2, aiproxy=3, agy=2))
        self.assertEqual(summary, "整体约 40% · M1 画一只猫 30%（预计 12-20）")
        m3_line = next(line for line in body.splitlines() if line.startswith("| **M3** "))
        self.assertEqual(m3_line, "| **M3** 导演 | 规格 5/5 已完成，实现任务未拆分 | — | 未设置 | M2 中期拆分 |")
        self.assertNotIn("█", m3_line)
        self.assertNotIn("100%", m3_line)

    def test_highlights_and_risks_before_now_and_omitted_when_empty(self):
        now = dt.datetime(2026, 12, 17, 18, tzinfo=dt.UTC)
        base_plan = {"overall": "约 40%", "milestones": {
            "M1": {"name": "画一只猫（试用）", "eta": "约 12-20"},
        }}
        milestones = [dict(title="M1", closed_issues=3, open_issues=7, due_on="2026-12-21T00:00:00Z")]
        pools = dict(codex=2, aiproxy=3, agy=2)

        plan = {**base_plan, "highlights": ["重点一", "重点二"], "risks": ["风险一"]}
        summary, body = overview(now, plan, milestones, [], pools)
        self.assertEqual(summary, "整体约 40% · M1 画一只猫 30%（预计 12-20）")
        self.assertIn("### 本期重点\n- 重点一\n- 重点二", body)
        self.assertIn("### 风险\n- 风险一", body)
        self.assertLess(body.index("### 本期重点"), body.index("### 风险"))
        self.assertLess(body.index("### 风险"), body.index("### 现在"))

        _, empty_body = overview(now, {**base_plan, "highlights": [], "risks": []}, milestones, [], pools)
        self.assertNotIn("### 本期重点", empty_body)
        self.assertNotIn("### 风险", empty_body)

        _, missing_body = overview(now, base_plan, milestones, [], pools)
        self.assertNotIn("### 本期重点", missing_body)
        self.assertNotIn("### 风险", missing_body)

    def test_downloads_section_with_and_without_packages(self):
        now = dt.datetime(2026, 12, 17, 18, tzinfo=dt.UTC)
        plan = {
            "overall": "约 40%",
            "milestones": {"M1": {"name": "画一只猫（试用）", "eta": "约 12-20"}},
            "downloads": {
                "note": "macOS 测试包已可下载",
                "url": "https://example.com/workflows/hua-desktop-packages.yml",
            },
        }
        milestones = [dict(title="M1", closed_issues=3, open_issues=7, due_on="2026-12-21T00:00:00Z")]
        pools = dict(codex=2, aiproxy=3, agy=2)

        packages = {
            "url": "https://example.com/runs/123",
            "artifacts": ["hua-unsigned-mac-arm64", "hua-unsigned-mac-x64"],
        }
        summary, body = overview(now, plan, milestones, [], pools, packages=packages)
        self.assertEqual(summary, "整体约 40% · M1 画一只猫 30%（预计 12-20）")
        self.assertIn("### 测试安装包", body)
        self.assertIn("macOS 测试包已可下载", body)
        self.assertIn("https://example.com/workflows/hua-desktop-packages.yml", body)
        self.assertIn("[运行记录](https://example.com/runs/123)", body)
        self.assertIn("`hua-unsigned-mac-arm64`、`hua-unsigned-mac-x64`", body)

        _, fallback_body = overview(now, plan, milestones, [], pools, packages=None)
        self.assertIn("### 测试安装包", fallback_body)
        self.assertIn("macOS 测试包已可下载", fallback_body)
        self.assertIn("https://example.com/workflows/hua-desktop-packages.yml", fallback_body)
        self.assertNotIn("最近成功构建", fallback_body)

    @patch("report.gh")
    def test_latest_packages_fetch_and_fallback(self, gh):
        gh.side_effect = [
            {"workflow_runs": [{"id": 99, "html_url": "https://example.com/runs/99"}]},
            {"artifacts": [
                {"name": "hua-unsigned-mac-arm64", "expired": False},
                {"name": "old-artifact", "expired": True},
            ]},
        ]
        self.assertEqual(
            latest_packages(),
            {"url": "https://example.com/runs/99", "artifacts": ["hua-unsigned-mac-arm64"]},
        )

        gh.side_effect = [{"workflow_runs": []}]
        self.assertIsNone(latest_packages())

        gh.side_effect = subprocess.CalledProcessError(1, "gh")
        self.assertIsNone(latest_packages())

    @patch("report.gh")
    def test_publish_both_project_fields(self, gh):
        from report import publish_project

        gh.return_value = {"id": "project-id"}
        publish_project("简介", "正文")
        args = gh.call_args.args
        self.assertIn("updateProjectV2(input:{projectId:$id, shortDescription:$summary, readme:$body})", args[3])
        self.assertIn("id=project-id", args)
        self.assertIn("summary=简介", args)
        self.assertIn("body=正文", args)


class ProjectStatus(unittest.TestCase):
    now = dt.datetime(2026, 12, 17, 1, tzinfo=dt.UTC)

    def test_status_sections(self):
        from report import status_body

        plan = {"overall": "约 35%", "status": "AT_RISK",
                "milestones": {"M1": {"name": "画一只猫", "eta": "约 12-20"}}}
        milestones = [dict(title="M1", closed_issues=3, open_issues=1)]
        issues = [dict(number=1, title="生图", pull_request={"merged_at": "2026-12-16T01:00:00Z"}),
                  dict(number=2, title="过期", pull_request={"merged_at": "2026-12-16T00:59:59Z"}),
                  dict(number=3, title="受阻", state="open", labels=[{"name": "blocked"}]),
                  dict(number=4, title="确认", state="open", labels=[{"name": "owner-decision"}]),
                  dict(number=5, title="已关闭", state="closed", labels=[{"name": "blocked"}])]
        body = status_body(self.now, plan, milestones, issues)
        for text in ("整体约 35% · 存在风险", "| M1 画一只猫 | 75%（3 / 4） | 约 12-20 |",
                     "合并 1 个 PR。#1 生图", "**风险**：#3 受阻", "**需要你做的**：#4 确认"):
            self.assertIn(text, body)
        self.assertNotIn("过期", body)
        self.assertNotIn("已关闭", body)

    def test_only_latest_five_titles_with_full_count(self):
        from report import status_body

        issues = [dict(number=n, title="完成", pull_request={"merged_at": f"2026-12-17T00:0{n}:00Z"})
                  for n in range(6)]
        body = status_body(self.now, {"overall": "约 35%", "status": "ON_TRACK", "milestones": {}}, [], issues)
        self.assertIn("合并 6 个 PR。最近 5 项：#5 完成、#4 完成", body)
        self.assertNotIn("#0 完成", body)

    @patch("report.gh")
    def test_publish_once_per_beijing_day(self, gh):
        from report import publish_status

        def project(stamp):
            updates = {"nodes": [{"createdAt": stamp}]}
            return {"data": {"user": {"projectV2": {"id": "project-id", "statusUpdates": updates}}}}

        gh.side_effect = [project("2026-12-16T15:59:59Z"),
                          {"data": {"createProjectV2StatusUpdate": {"statusUpdate": {"id": "update"}}}},
                          project("2026-12-16T16:00:00Z")]
        publish_status(self.now, "OFF_TRACK", "正文")
        args = gh.call_args.args
        for field in ("createProjectV2StatusUpdate", "projectId:$id", "status:$status", "body:$body",
                      'startDate:"2026-12-14"', 'targetDate:"2027-02-05"'):
            self.assertIn(field, args[3])
        for arg in ("id=project-id", "status=OFF_TRACK", "body=正文"):
            self.assertIn(arg, args)
        publish_status(self.now, "OFF_TRACK", "正文")
        self.assertEqual(gh.call_count, 3)
