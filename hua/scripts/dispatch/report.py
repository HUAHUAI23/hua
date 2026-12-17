"""生成计划表工程总览与置顶 Issue 日报。"""

import argparse
from collections import Counter
import csv
import datetime as dt
import subprocess

from common import HERE, POOLS, STATE, TASKS, gh, read, run
from policy import limits

TITLE = "进度总表"


def tokens(rows):
    pool_totals = Counter({pool: 0 for pool in POOLS})
    tasks = Counter()
    for row in rows:
        n = int(row["tokens"] or 0)
        pool_totals[row["pool"]] += n
        if n > 0:
            tasks[row["number"], row["effort"]] += n
    lines = [" · ".join(f"{pool} {total:,}" for pool, total in pool_totals.items())]
    if not tasks:
        return lines + ["尚无已结束任务的用量记录。"]
    counts = Counter(level for _, level in tasks)
    totals = Counter()
    for (_, level), n in tasks.items():
        totals[level] += n
    lines += ["", "用量最高的五项及所有超出同强度平均值两倍的任务（按任务和强度汇总，包含重试）", ""]
    for rank, ((number, level), value) in enumerate(tasks.most_common()):
        ratio = value * counts[level] / totals[level]
        if rank < 5 or ratio > 2:
            flag = " **超过两倍**" if ratio > 2 else ""
            lines.append(f"- #{number} · {level} · {value:,} · 同强度平均值的 {ratio:.2f} 倍{flag}")
    return lines


def pages(endpoint):
    return [i for page in gh("api", "--paginate", "--slurp", "repos/{owner}/{repo}/" + endpoint)
            for i in page]


def overview(now, plan, milestones, issues, pools):
    beijing = now.astimezone(dt.timezone(dt.timedelta(hours=8)))
    lines = ["## 🎯 hua 工程总览", "", f"> 更新于 {beijing:%m-%d %H:%M}（北京时间）", "",
             f"### 整体进度：{plan['overall']}", "",
             "| 里程碑 | 进度 | 完成 / 总数 | 计划截止 | 预计完成 |", "|---|---|---|---|---|"]
    summary = [f"整体{plan['overall']}"]
    by_title = {m["title"]: m for m in milestones}
    for key, info in plan["milestones"].items():
        m = by_title[key]
        done = m["closed_issues"]
        total = done + m["open_issues"]
        progress, count = "未拆分", "—"
        if total:
            filled = round(10 * done / total)
            bar = "█" * filled + "░" * (10 - filled)
            progress, count = f"`{bar}` {done / total:.0%}", f"{done} / {total}"
            if key in ("M1", "M2"):
                name = info["name"].split("（")[0]
                summary.append(f"{key} {name} {done / total:.0%}（预计 {info['eta'].removeprefix('约 ')}）")
        due = m["due_on"][5:10] if m["due_on"] else "未设置"
        lines.append(f"| **{key}** {info['name']} | {progress} | {count} | {due} | {info['eta']} |")

    counts = Counter()
    decisions = []
    merged = 0
    for issue in issues:
        if "pull_request" in issue:
            stamp = issue["pull_request"].get("merged_at")
            if stamp and now - dt.timedelta(hours=24) <= dt.datetime.fromisoformat(stamp) <= now:
                merged += 1
        elif issue["state"] == "open":
            labels = {label["name"] for label in issue["labels"]}
            counts.update(labels)
            if "owner-decision" in labels:
                number = issue["number"]
                decisions.append(f"- [#{number}](https://github.com/HUAHUAI23/hua/issues/{number}) {issue['title']}")

    concurrency = "、".join(f"{pool} {pools[pool]}" for pool in POOLS)
    lines += ["", "### 现在", f"- 近 24 小时合并 **{merged}** 个 PR",
              f"- 审查中 **{counts['in-review']}** · 开发中 **{counts['in-progress']}** · "
              f"排队待派 **{counts['ready']}** · 卡住 **{counts['blocked']}**",
              f"- 工程师并发：{concurrency}", "", "### 需要你做的"]
    lines += decisions or ["- 暂无待拍板事项"]
    lines += ["", "### 怎么看", "- **里程碑** 视图列出各阶段的任务和状态",
              "- **派活看板** 显示待派 → 开发中 → 审查中 → 完成",
              "- [时间线](https://github.com/users/HUAHUAI23/projects/1/views/4) 显示各任务的计划起止日期",
              "- 每日进度汇总见置顶 Issue [#116](https://github.com/HUAHUAI23/hua/issues/116)"]
    return " · ".join(summary), "\n".join(lines)


def report(today, body, issues):
    lines = [body, "", f"## 今天合并（{today} UTC）", ""]
    lines += [f"- #{i['number']} {i['title']}" for i in issues
              if ((i.get("pull_request") or {}).get("merged_at") or "")[:10] == str(today)] or ["今天尚无合并。"]
    lines += ["", "## 卡住与待拍板", ""]
    pending = []
    for i in issues:
        labels = {x["name"] for x in i["labels"]}
        if i["state"] == "open" and labels.intersection({"blocked", "b0"}):
            pending.append(f"- {'待 B0 处理' if 'b0' in labels else '受阻'} · #{i['number']} {i['title']}")
    lines += pending or ["暂无受阻或需 B0 拍板的事项。"]
    lines += ["", "## 累计 token 用量", ""]
    path = TASKS / "tasks.csv"
    if path.exists():
        with path.open() as f:
            lines += tokens(csv.DictReader(f))
    else:
        lines += tokens([])
    return "\n".join(lines) + "\n"


def publish_project(summary, body):
    project = gh("project", "view", "1", "--owner", "HUAHUAI23", "--format", "json")
    mutation = """mutation($id:ID!, $summary:String!, $body:String!) {
      updateProjectV2(input:{projectId:$id, shortDescription:$summary, readme:$body}) {
        projectV2 { id }
      }
    }"""
    gh("api", "graphql", "-f", f"query={mutation}", "-f", f"id={project['id']}",
       "-f", f"summary={summary}", "-f", f"body={body}")


def publish(body):
    matches = [i for i in gh("issue", "list", "--limit", "1000", "--json", "title,number,isPinned")
               if i["title"] == TITLE]
    if len(matches) > 1:
        raise ValueError("有多个同名总表，请 B0 核对")
    if matches:
        number = str(matches[0]["number"])
        subprocess.run(["gh", "issue", "edit", number, "--body-file", "-"], input=body, text=True, check=True)
    else:
        url = subprocess.check_output(["gh", "issue", "create", "--title", TITLE, "--body-file", "-"],
                                      input=body, text=True).strip()
        number = url.split("/")[-1]
        print(url)
    if not matches or not matches[0]["isPinned"]:
        print(run("gh", "issue", "pin", number))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--preview", action="store_true")
    parser.add_argument("--project", action="store_true", help="更新计划表简介与 README")
    args = parser.parse_args()
    milestones = pages("milestones?state=all&per_page=100")
    issues = pages("issues?state=all&per_page=100")
    now = dt.datetime.now(dt.UTC)
    plan = read(HERE.parents[1] / "docs/plan-overview.json")
    pools = limits((STATE / "pools.conf").read_text())
    summary, body = overview(now, plan, milestones, issues, pools)
    if not args.project:
        body = report(now.date(), body, issues)
    if args.preview:
        if args.project:
            print(summary)
        print(body)
    elif args.project:
        publish_project(summary, body)
    else:
        publish(body)
