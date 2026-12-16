"""根据 GitHub 实际进度与任务用量更新同一张置顶 Issue。"""

import argparse
from collections import Counter
import csv
import datetime as dt
import math
import subprocess

from common import POOLS, TASKS, gh, run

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


def report(today):
    milestones = pages("milestones?state=all&per_page=100")
    issues = pages("issues?state=all&per_page=100")
    lines = [f"更新于 {today}（UTC） · [查看里程碑时间线](https://github.com/users/HUAHUAI23/projects/1/views/4)",
             "", "## 里程碑", "", "| 阶段 | 完成 | 目标日期 | 预计完成 |", "|---|---|---|---|"]
    since = (today - dt.timedelta(days=6)).isoformat()
    for m in sorted(milestones, key=lambda m: m["title"]):
        remaining, done = m["open_issues"], m["closed_issues"]
        total = remaining + done
        recent = sum(1 for i in issues if (i["milestone"] or {}).get("number") == m["number"]
                     and i["closed_at"] and i["closed_at"][:10] >= since)
        completion = f"{done}/{total}（{done / total:.0%}）" if total else "尚无任务"
        forecast = "样本不足"
        if not remaining:
            forecast = "已完成" if total else "待排期"
        elif recent:
            forecast = today + dt.timedelta(days=math.ceil(7 * remaining / recent))
        lines.append(f"| {m['title']} | {completion} | {(m['due_on'] or '未设置')[:10]} | {forecast} |")
    lines += ["", "预计日期按最近七个自然日关闭的 Issue 和 PR 数量推算，未计入尚未拆分的任务。",
              "", "## 今天合并", ""]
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
    args = parser.parse_args()
    body = report(dt.datetime.now(dt.UTC).date())
    if args.preview:
        print(body)
    else:
        publish(body)
