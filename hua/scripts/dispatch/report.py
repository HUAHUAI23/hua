"""生成计划表工程总览与置顶 Issue 日报。"""

import argparse
from collections import Counter
import csv
import datetime as dt
import subprocess
import time

from common import HERE, POOLS, STATE, TASKS, gh, read, run
from policy import limits

BEIJING = dt.timezone(dt.timedelta(hours=8))
STATUS_TEXT = {"ON_TRACK": "按计划推进", "AT_RISK": "存在风险", "OFF_TRACK": "偏离计划"}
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


def progress_rows(plan, milestones):
    by_title = {m["title"]: m for m in milestones}
    for key, info in plan["milestones"].items():
        m = by_title[key]
        done = m["closed_issues"]
        total = done + m["open_issues"]
        yield key, info, m, done, total


def recent_merges(now, issues):
    for issue in issues:
        stamp = issue.get("pull_request", {}).get("merged_at")
        if stamp and now - dt.timedelta(hours=24) <= dt.datetime.fromisoformat(stamp) <= now:
            yield issue


def status_body(now, plan, milestones, issues):
    lines = [f"**整体{plan['overall']} · {STATUS_TEXT[plan['status']]}**", "",
             "| 里程碑 | 进度 | 预计完成 |", "|---|---|---|"]
    for key, info, _, done, total in progress_rows(plan, milestones):
        eta = info["eta"]
        progress = f"{done / total:.0%}（{done} / {total}）" if total else "未拆分"
        if eta == "已验收":
            progress, eta = "✅ 已验收", "—"
        lines.append(f"| {key} {info['name']} | {progress} | {eta} |")

    merged = list(recent_merges(now, issues))
    risks, decisions = [], []
    for issue in issues:
        if "pull_request" in issue or issue["state"] != "open":
            continue
        labels = {label["name"] for label in issue["labels"]}
        item = f"#{issue['number']} {issue['title']}"
        if "blocked" in labels:
            risks.append(item)
        if "owner-decision" in labels:
            decisions.append(item)
    merged.sort(key=lambda i: i["pull_request"]["merged_at"], reverse=True)
    completed = "、".join(f"#{i['number']} {i['title']}" for i in merged[:5])
    if len(merged) > 5:
        completed = "最近 5 项：" + completed
    lines += ["", f"**近 24 小时**：合并 {len(merged)} 个 PR。{completed}",
              "", "**风险**：" + ("、".join(risks) or "暂无标记为受阻的任务。"),
              "", "**需要你做的**：" + ("、".join(decisions) or "暂无。")]
    return "\n".join(lines)


def latest_packages():
    try:
        runs = gh(
            "api",
            "repos/{owner}/{repo}/actions/workflows/hua-desktop-packages.yml/runs"
            "?branch=main&status=success&per_page=1",
        ).get("workflow_runs") or []
        if not runs:
            return None
        run_info = runs[0]
        artifacts = gh(
            "api",
            f"repos/{{owner}}/{{repo}}/actions/runs/{run_info['id']}/artifacts",
        ).get("artifacts") or []
    except (subprocess.SubprocessError, ValueError, KeyError, OSError):
        return None
    names = [a["name"] for a in artifacts if not a.get("expired")]
    return {"url": run_info["html_url"], "artifacts": names}


def overview(now, plan, milestones, issues, pools, packages=None):
    beijing = now.astimezone(BEIJING)
    lines = ["## 🎯 hua 工程总览", "", f"> 更新于 {beijing:%m-%d %H:%M}（北京时间）", "",
             f"### 整体进度：{plan['overall']}", "",
             "| 里程碑 | 进度 | 完成 / 总数 | 计划截止 | 预计完成 |", "|---|---|---|---|---|"]
    summary = [f"整体{plan['overall']}"]
    for key, info, m, done, total in progress_rows(plan, milestones):
        progress, count = "未拆分", "—"
        if info.get("phase") == "spec":
            progress = info.get("note") or "规格阶段"
        elif total:
            filled = round(10 * done / total)
            bar = "█" * filled + "░" * (10 - filled)
            progress, count = f"`{bar}` {done / total:.0%}", f"{done} / {total}"
            if key in ("M1", "M2"):
                name = info["name"].split("（")[0]
                summary.append(f"{key} {name} {done / total:.0%}（预计 {info['eta'].removeprefix('约 ')}）")
        due = m["due_on"][5:10] if m["due_on"] else "未设置"
        lines.append(f"| **{key}** {info['name']} | {progress} | {count} | {due} | {info['eta']} |")

    for title, key in (("本期重点", "highlights"), ("风险", "risks")):
        items = plan.get(key)
        if items:
            lines += ["", f"### {title}"] + [f"- {item}" for item in items]

    counts = Counter()
    decisions = []
    merged = sum(1 for _ in recent_merges(now, issues))
    for issue in issues:
        if "pull_request" not in issue and issue["state"] == "open":
            labels = {label["name"] for label in issue["labels"]}
            counts.update(labels)
            if "owner-decision" in labels:
                number = issue["number"]
                decisions.append(f"- [#{number}](https://github.com/HUAHUAI23/hua/issues/{number}) {issue['title']}")

    concurrency = "、".join(f"{pool} {pools[pool]}" for pool in POOLS if pool in pools)
    lines += ["", "### 现在", f"- 近 24 小时合并 **{merged}** 个 PR",
              f"- 审查中 **{counts['in-review']}** · 开发中 **{counts['in-progress']}** · "
              f"排队待派 **{counts['ready']}** · 卡住 **{counts['blocked']}**",
              f"- 工程师并发：{concurrency}", "", "### 需要你做的"]
    lines += decisions or ["- 暂无待拍板事项"]

    downloads = plan.get("downloads") or {}
    download_lines = []
    note, url = downloads.get("note"), downloads.get("url")
    if note and url:
        download_lines.append(f"- {note}（[查看全部构建]({url})）")
    elif note:
        download_lines.append(f"- {note}")
    elif url:
        download_lines.append(f"- [查看全部构建]({url})")
    if packages:
        names = "、".join(f"`{name}`" for name in packages.get("artifacts") or [])
        suffix = f" · 制品：{names}" if names else ""
        download_lines.append(f"- 最近成功构建：[运行记录]({packages['url']}){suffix}")
    if download_lines:
        lines += ["", "### 测试安装包"] + download_lines

    lines += ["", "### 怎么看", "- **里程碑** 视图列出各阶段的任务和状态",
              "- **派活看板** 显示待派 → 开发中 → 审查中 → 完成",
              "- [时间线](https://github.com/users/HUAHUAI23/projects/1/views/4) 显示各任务的计划起止日期",
              "- 每日进度汇总见置顶 Issue [#116](https://github.com/HUAHUAI23/hua/issues/116)"]
    return " · ".join(summary), "\n".join(lines)


def efficiency(rows, now):
    """最近 24 小时的返工与会话用量，用来发现拆得过大或反复退回的任务。"""
    names = {"work": "实现", "fix": "返工", "review": "审查"}
    recent = [r for r in rows if r["kind"] in names and float(r["end"]) > now - 86400]
    if not recent:
        return ["最近 24 小时没有结束的会话。"]
    total = sum(int(r["tokens"] or 0) for r in recent) or 1
    lines = []
    for kind, name in names.items():
        used = [int(r["tokens"] or 0) for r in recent if r["kind"] == kind]
        lines.append(f"- {name} {len(used)} 次 · {sum(used) / 1e6:,.0f}M · 占 {sum(used) / total:.0%}")
    fixes = Counter(r["number"] for r in recent if r["kind"] == "fix")
    often = [f"#{number}（{n} 次）" for number, n in fixes.most_common() if n >= 4]
    large = [f"#{r['number']}（{int(r['tokens']) / 1e6:.0f}M）" for r in recent if int(r["tokens"] or 0) > 20e6]
    lines.append("- 返工 4 次以上：" + ("、".join(often) or "无"))
    lines.append("- 单次会话超过 20M：" + ("、".join(large) or "无"))
    return lines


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
    path = TASKS / "tasks.csv"
    rows = []
    if path.exists():
        with path.open() as f:
            rows = list(csv.DictReader(f))
    lines += ["", "## 最近 24 小时返工与用量", "", *efficiency(rows, time.time())]
    lines += ["", "## 累计 token 用量", "", *tokens(rows)]
    return "\n".join(lines) + "\n"


def publish_status(now, status, body):
    query = """query {
      user(login:"HUAHUAI23") { projectV2(number:1) {
        id statusUpdates(first:1, orderBy:{field:CREATED_AT,direction:DESC}) { nodes { createdAt } }
      } }
    }"""
    project = gh("api", "graphql", "-f", f"query={query}")["data"]["user"]["projectV2"]
    latest = project["statusUpdates"]["nodes"]
    if latest:
        created = dt.datetime.fromisoformat(latest[0]["createdAt"])
        if created.astimezone(BEIJING).date() == now.astimezone(BEIJING).date():
            return
    mutation = """mutation($id:ID!, $status:ProjectV2StatusUpdateStatus!, $body:String!) {
      createProjectV2StatusUpdate(input:{projectId:$id, status:$status, body:$body,
        startDate:"2026-12-14", targetDate:"2027-02-05"}) { statusUpdate { id } }
    }"""
    result = gh("api", "graphql", "-f", f"query={mutation}", "-f", f"id={project['id']}",
                "-f", f"status={status}", "-f", f"body={body}")
    if not result["data"]["createProjectV2StatusUpdate"]["statusUpdate"]["id"]:
        raise ValueError("未收到项目状态更新 ID")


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
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--status", action="store_true", help="发布计划表每日状态")
    mode.add_argument("--project", action="store_true", help="更新计划表简介与 README")
    args = parser.parse_args()
    milestones = pages("milestones?state=all&per_page=100")
    issues = pages("issues?state=all&per_page=100")
    now = dt.datetime.now(dt.UTC)
    plan = read(HERE.parents[1] / "docs/plan-overview.json")
    if args.status:
        body = status_body(now, plan, milestones, issues)
        if args.preview:
            print(body)
        else:
            publish_status(now, plan["status"], body)
    else:
        pools = limits((STATE / "pools.conf").read_text())
        packages = latest_packages() if plan.get("downloads") else None
        summary, body = overview(now, plan, milestones, issues, pools, packages=packages)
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
