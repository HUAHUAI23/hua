"""离线验证计划表的审查等级与手工排期。"""

import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("sync_plan", Path(__file__).resolve().parents[1] / "sync-plan.py")
plan = importlib.util.module_from_spec(spec)
spec.loader.exec_module(plan)


class ReviewPlan(unittest.TestCase):
    @patch.object(plan, "gh")
    @patch.object(plan, "project")
    def test_create_once_and_sync_changed_levels(self, project, gh):
        fields = [{"name": "审查等级", "id": "tier", "options": [
            {"name": "self", "id": "S"}, {"name": "cross", "id": "C"}]}]
        nodes = []
        issues = []
        for n, labels in enumerate((["review/self"], ["review/cross"], [], ["review/self", "review/cross"])):
            issues.append(dict(number=n, html_url=str(n), labels=[dict(name=s) for s in ["ready", *labels]],
                               state="open", body="", milestone=dict(title="M0")))
            values = [dict(field=dict(name="状态"), name="ready"), dict(field=dict(name="开始"), date="2027-01-01")]
            if n == 1:
                values.append(dict(field=dict(name="审查等级"), name="self"))
            nodes.append(dict(id=str(n), content=dict(url=str(n)), fieldValues=dict(nodes=values)))

        def pages(*args):
            if "graphql" in args and "--paginate" in args:
                return [dict(data=dict(node=dict(items=dict(nodes=nodes))))]
            if "graphql" not in args:
                return [issues]

        gh.side_effect = pages
        project.side_effect = [dict(fields=[]), {}, dict(fields=fields), dict(id="P")]
        plan.sync()
        self.assertEqual(project.call_args_list[1].args, ("field-create", "--name", "审查等级",
                         "--data-type", "SINGLE_SELECT", "--single-select-options", "self,cross"))
        for n, option in enumerate("SCCC"):
            mutation = gh.call_args_list[n + 2].args[-1]
            self.assertIn(f'itemId:"{n}",fieldId:"tier",value:{{singleSelectOptionId:"{option}"}}', mutation)
            nodes[n]["fieldValues"]["nodes"] = nodes[n]["fieldValues"]["nodes"][:2] + [
                dict(field=dict(name="审查等级"), name="self" if n == 0 else "cross")]
        gh.reset_mock()
        project.side_effect = [dict(fields=fields), dict(id="P")]
        plan.sync()
        self.assertEqual(gh.call_count, 2)
