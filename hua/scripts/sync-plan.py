#!/usr/bin/env python3
"""同步 hua 计划表。首次按里程碑填计划日期，保留手工排期与没有标注估时的空值。

运行前请确认 gh 已登录，且凭据具有 GitHub 的 `project` 读写权限。
在仓库根目录运行以下命令会更新「hua 计划表」看板。

    hua/scripts/sync-plan.py
"""

import json
import re
import subprocess

OWNER = "HUAHUAI23"
REPO = f"{OWNER}/hua"
PROJECT = "1"
START = dict(zip(("M0", "M1", "M2", "M3", "M4", "M5"),
                 ("2026-12-12", "2026-12-15", "2026-12-21", "2027-01-04", "2026-12-28", "2027-01-18")))


def gh(*args):
    return json.loads(subprocess.check_output(["gh", *args], timeout=90))


def project(command, *args):
    return gh("project", command, PROJECT, "--owner", OWNER, "--format", "json", *args)


def update(project_id, fields, item_id, values):
    changes = []
    for name, value in values.items():
        field = fields[name]
        if "options" in field:
            option = next(o["id"] for o in field["options"] if o["name"] == value)
            data = f'singleSelectOptionId:"{option}"'
        else:
            key = "number" if isinstance(value, float) else "date"
            data = f"{key}:{json.dumps(value)}"
        changes.append(f'''f{len(changes)}:updateProjectV2ItemFieldValue(input:{{
          projectId:"{project_id}",itemId:"{item_id}",fieldId:"{field['id']}",value:{{{data}}}
        }}){{clientMutationId}}''')
    gh("api", "graphql", "-f", "query=mutation{" + "\n".join(changes) + "}")


def project_fields():
    return {f["name"]: f for f in project("field-list", "--limit", "100")["fields"]}


def sync():
    fields = project_fields()
    if "审查等级" not in fields:
        project("field-create", "--name", "审查等级", "--data-type", "SINGLE_SELECT",
                "--single-select-options", "self,cross")
        fields = project_fields()
    project_id = project("view")["id"]
    # gh project item-list 会把中文字段名的第一个字损坏，直接读取 GraphQL 字段名。
    query = """query($id:ID!, $endCursor:String){
      node(id:$id){... on ProjectV2{items(first:50,after:$endCursor){
        pageInfo{hasNextPage endCursor}
        nodes{id content{...on Issue{url}} fieldValues(first:30){nodes{
          ...on ProjectV2ItemFieldSingleSelectValue{name field{...on ProjectV2FieldCommon{name}}}
          ...on ProjectV2ItemFieldNumberValue{number field{...on ProjectV2FieldCommon{name}}}
          ...on ProjectV2ItemFieldDateValue{date field{...on ProjectV2FieldCommon{name}}}
        }}}
      }}}
    }"""
    items = {}
    for page in gh("api", "graphql", "--paginate", "--slurp", "-f", f"id={project_id}", "-f", f"query={query}"):
        for node in page["data"]["node"]["items"]["nodes"]:
            if url := (node["content"] or {}).get("url"):
                item = items[url] = {"id": node["id"]}
                for field in node["fieldValues"]["nodes"]:
                    if field and field["field"]:
                        item[field["field"]["name"]] = field.get("name", field.get("number", field.get("date")))
    pages = gh("api", "--paginate", "--slurp", f"repos/{REPO}/issues?state=all&per_page=100")
    for issue in (i for page in pages for i in page if "pull_request" not in i):
        labels = {label["name"] for label in issue["labels"]}
        status = next((s for s in ("blocked", "in-review", "in-progress", "ready") if s in labels), None)
        url = issue["html_url"]
        item = items.get(url, {})
        if not status and not (item and issue["state"] == "closed"):
            continue
        values = {"状态": "done" if issue["state"] == "closed" else status}
        values["审查等级"] = "self" if labels.intersection({"review/self", "review/cross"}) == {"review/self"} else "cross"
        for label in labels:
            prefix, _, value = label.partition("/")
            if prefix in ("pool", "effort") and value:
                values["池" if prefix == "pool" else "强度"] = value
        estimate = re.search(r"估时[：:\s]*(\d+(?:\.\d+)?)\s*(人日|小时)", issue["body"] or "")
        if estimate:
            values["估时（人日）"] = float(estimate[1]) / (2 if estimate[2] == "小时" else 1)
        milestone = issue["milestone"] or {}
        if milestone.get("title") in START:
            values["开始"] = item.get("开始") or START[milestone["title"]]
            if milestone.get("due_on"):
                values["结束"] = item.get("结束") or milestone["due_on"][:10]
        changes = {k: v for k, v in values.items() if item.get(k) != v}
        if changes:
            item_id = item.get("id") or project("item-add", "--url", url)["id"]
            update(project_id, fields, item_id, changes)
            print(f"#{issue['number']} {changes}", flush=True)


if __name__ == "__main__":
    sync()
