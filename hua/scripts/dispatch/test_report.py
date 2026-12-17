"""工程总览与日报使用相同的计划和 GitHub 统计。"""

import datetime as dt
import unittest
from unittest.mock import patch

from report import overview, report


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
