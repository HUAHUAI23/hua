"""派发次序、任务状态转换和池冷却。时间统一为 Unix 秒。"""

import re

from common import EFFORTS, POOLS, estimate
from rebase import by_author, review_since

LABELS = ("ready", "in-progress", "in-review", "blocked")


def limits(text):
    values = {}
    for line in text.splitlines():
        parts = line.partition("#")[0].split()
        if not parts:
            continue
        if len(parts) != 2 or parts[0] not in POOLS or not parts[1].isdigit() or parts[0] in values:
            raise ValueError(f"pools.conf 无效行 {line}")
        values[parts[0]] = int(parts[1])
    return {k: values.get(k, 0) for k in POOLS}


def label(issue, prefix, fallback):
    return next((s[len(prefix):] for s in issue["labels"] if s.startswith(prefix)), fallback)


def priority(issue):
    milestone = (issue.get("milestone") or {}).get("title", "")
    rank = int(milestone[1:]) if re.fullmatch(r"M\d+", milestone) else 999
    return (rank, not issue["labels"].intersection({"critical", "critical-path", "关键路径"}),
            label(issue, "pool/", "any") == "any", issue["number"])


def dependencies(body):
    return {int(n) for line in re.findall(r"(?im)depends on[ \t:：]+([^\n]+)", body)
            for n in re.findall(r"#(\d+)", line)}


def ready(issue, merged):
    return ("ready" in issue["labels"] and not issue["labels"].intersection({"b0", *LABELS[1:]})
            and all(merged(n) for n in dependencies(issue["body"])))


def next_reviewer(roster, author, previous):
    """按登记顺序从上次署名的下一位开始，跳过作者。"""
    names = list(roster.values())
    offset = names.index(previous) + 1 if previous in names else 0
    return next(name for name in names[offset:] + names[:offset] if name != roster[author])


def self_review(issue):
    labels = issue["labels"]
    return "review/self" in labels and "review/cross" not in labels


def new_task(issue, slot, pool, reviewer):
    effort = label(issue, "effort/", "high")
    if effort not in EFFORTS:
        raise ValueError(f"未知强度 {effort}")
    return dict(number=issue["number"], author=slot, original=pool, reviewer=reviewer, self_review=self_review(issue),
                level=effort, days=estimate(issue["body"]), attempt=0, retries=0,
                windows=[], kind="work", state="queued", pool=pool, slot=slot, effort=effort)


def next_stage(job, kind, slot, *, rebase_head=None):
    job.pop("cross_unavailable", None)
    review = kind == "review"
    effort = "high" if review else job["level"]
    job.update(kind=kind, state="queued", sid=None, sid_cli=None, reason="", after=0, slot=slot,
               pool=None if review else job["original"], rebase_head=rebase_head,
               effort="low" if rebase_head else effort)


def latest_review(pr, reviewer, *, changes_only=False):
    """接受所有退回，批准须由指定审查人或自审作者给出。"""
    for comment in reversed(pr["comments"]):
        vote = re.match(r"^/(approve|changes)\s+(\S+)", comment["body"])
        if not vote or (changes_only and vote[1] != "changes"):
            continue
        if reviewer == "self":
            if vote[1] == "changes" or (vote[2] == "self" and by_author(pr, comment)):
                return vote[1], comment
        elif vote[2] == reviewer or vote[1] == "changes":
            return vote[1], comment
    return None, None


def rejections(pr):
    return sum(bool(re.match(r"/changes\s+\S", c["body"])) for c in pr["comments"])


def latest_vote(pr, reviewer, *, changes_only=False):
    """作者补交验收证据后可请求原审查人复审，仍需其重新表态。"""
    vote, comment = latest_review(pr, reviewer, changes_only=changes_only)
    if (vote == "changes" and reviewer != "self" and not reviewer.startswith("B0-")
            and comment["body"].split()[1] == reviewer):
        name = re.escape(reviewer)
        request = re.compile(rf"^(?:请\s*{name}\s*复审|{name}\s*[,，]\s*请复审)")
        if any(by_author(pr, reply) and reply["createdAt"] > comment["createdAt"]
               and request.match(reply["body"]) for reply in pr["comments"]):
            return None, None
    return vote, comment["createdAt"] if comment else None


def decision(pr, reviewer):
    vote, date = latest_vote(pr, reviewer)
    if vote and date > review_since(pr, reviewer):
        return vote


def timeout_reason(job, now, last_log, last_commit):
    # 等整仓构建锁最长 15 分钟，加上构建本身，部分 CLI 期间不写日志。
    if now - last_log >= 2400:
        return "日志 40 分钟无增长"
    if now - max(last_commit, job["start"]) >= 3600:
        return "1 小时无新提交，请说明卡点"
    if job["days"] and now - job["start"] > job["days"] * 2 * 7200:
        return "超过估时两倍，请说明卡点"
    return ""


def retry(job, health, error, now, reason):
    job["reason"] = reason
    if error == "manual":
        job["state"] = "manual"
        return
    if error == "host":
        job.update(after=now + 60, state="queued")
        return
    if error in ("login", "launch"):
        health["failures"] = health.get("failures", 0) + 1
        if health["failures"] >= 2:
            health["disabled"] = True
            job.update(state="blocked", reason="连续启动失败，请检查登录和 CLI")
            return
    if error == "quota":
        health.update(until=now + 1800, probe=True)
        job["pool"] = None
    if error == "rate":
        health["until"] = now + 720
    if job["retries"] >= 2 or (error == "hang" and job.get("hung")):
        job["state"] = "blocked"
        return
    if error == "hang":
        job["hung"] = True
    job.update(state="queued", after=now + (720 if error == "rate" else 0),
               retries=job["retries"] + 1)


def remaining_quota(pool, output, models=()):
    """从 usage 输出取 (5 小时窗口, 每周) 剩余百分比，同类有多行时取最小值。任一读不到时返回 None。"""
    windows = ([], [])
    groups = {"gemini" if model.startswith("gemini") else "claude" for model in models}
    for line in output.splitlines():
        if pool in ("claude", "codex"):
            match = re.match(r"Current [^:]+:\s*(\d+(?:\.\d+)?)% used", line)
            value = 100 - float(match[1]) if match else None
        else:
            match = re.search(r"(\d+(?:\.\d+)?)%", line)
            value = float(match[1]) if match and any(g in line.lower() for g in groups) else None
        if value is not None:
            windows["week" in line.lower()].append(value)
    return (min(windows[0]), min(windows[1])) if all(windows) else None
