"""每轮先核实已派任务和审查结论，再从就绪队列补足空位。"""

import argparse
import datetime as dt
import fcntl
import os
import re
import subprocess
import sys
import time
import traceback

from common import (EFFORTS, HERE, LOGS, METERED, POOLS, ROOT, STATE, TASKS, gh, model_config, pool_model, read,
                    run, save, session_cli)
from desktop_checks import TARGETS, infrastructure
from policy import (LABELS, decision, label, latest_review, latest_vote, limits,
                    new_task, next_reviewer, next_stage, priority, ready, rejections, remaining_quota, retry,
                    self_review)
from rebase import behind_main, compare_main, needs_rebase, waiting_for_checks
from report import BEIJING
from runtime import SESSION, cleanup, close_later, idle, jobs, monitor, record, slots, start, store

HEALTH = STATE / "health.json"
PR_FIELDS = ("number,body,author,headRefName,headRefOid,commits,comments,state,isDraft,statusCheckRollup,"
             "baseRefName,mergeStateStatus")


# 跨池审查无名额时，等待多久后允许同池的另一名工程师审查。
CROSS_WAIT = 120
# 未合并的 PR 达到此数时，只派 M0 新任务，先把写好的合并掉。
MAX_OPEN_PRS = 7


def alert(key, text):
    seen = LOGS / "b0-seen"
    if seen.exists() and key in seen.read_text().splitlines():
        return
    with (LOGS / "b0-alerts.log").open("a") as log:
        print(dt.datetime.now().strftime("%F %T"), "B0 待办：" + text, file=log)
    with seen.open("a") as f:
        print(key, file=f)


def self_update(loaded):
    """仅更新运行控制器的 P4 管理克隆。保留启动版本，以便 exec 失败后重试。"""
    repo = HERE.parents[2]
    if repo != ROOT / "P4" / "hua":
        return loaded

    def git(*args):
        return run("git", "-C", repo, *args)

    step = "读取启动版本"
    target = ""
    try:
        loaded = loaded or git("rev-parse", "HEAD")
        step = "获取 origin/main"
        git("fetch", "origin", "main")
        target = git("rev-parse", "origin/main")
        if loaded == target or not git("log", "-1", "--format=%H", f"{loaded}..{target}", "--",
                                       "hua/scripts/dispatch/", "hua/scripts/auto-merge.sh",
                                       "hua/scripts/b0-pending.sh"):
            return loaded
        step = "检查管理克隆"
        if git("branch", "--show-current") != "main":
            alert("dispatch-branch-" + target, "P4 未检出 main，未自动更新派活脚本")
            return loaded
        if git("status", "--porcelain", "--untracked-files=normal"):
            alert("dispatch-dirty-" + target, "P4 工作树不干净，请处理本地改动后等待派活脚本自动更新")
            return loaded
        step = "快进 main"
        git("merge", "--ff-only", target)
        step = "重启控制器"
        os.execv(sys.executable, [sys.executable, *sys.orig_argv[1:]])
    except (OSError, subprocess.SubprocessError):
        traceback.print_exc()
        alert(f"dispatch-update-{step}-{target}", f"P4 派活脚本自动更新失败（{step}），请检查 dispatch.log")
    return loaded


def merged(number):
    ref = gh("api", f"repos/{{owner}}/{{repo}}/issues/{number}")
    if "pull_request" in ref:
        return bool(ref["pull_request"].get("merged_at"))
    if ref["state"] != "closed":
        return False
    item = gh("issue", "view", str(number), "--json", "closedByPullRequestsReferences,state")
    return item["state"] == "CLOSED" and any(
        gh("pr", "view", str(pr["number"]), "--json", "state")["state"] == "MERGED"
        for pr in item["closedByPullRequestsReferences"])


def set_label(issue, status, b0=False):
    labels = issue["labels"]
    add = {status} if status else set()
    if b0:
        add.add("b0")
    remove = (labels.intersection(LABELS) - add)
    if remove or add - labels:
        args = ["gh", "issue", "edit", str(issue["number"])]
        if add - labels:
            args += ["--add-label", ",".join(sorted(add - labels))]
        if remove:
            args += ["--remove-label", ",".join(sorted(remove))]
        run(*args)
        labels.difference_update(remove)
        labels.update(add)


def block(job, issue):
    job["state"] = "blocked"
    store(job)
    alert(f"dispatch#{job['number']}@{job.get('key')}", f"#{job['number']} {job['reason']}")
    set_label(issue, "blocked", True)
    run("gh", "issue", "comment", str(job["number"]), "--body",
        f"派活暂停。{job['reason']}。槽位 {job['slot']}，日志 {job.get('key', '无')}.log，请 B0 处理。")


def pull(job):
    if job.get("pr"):
        return gh("pr", "view", str(job["pr"]), "--json", PR_FIELDS)
    prs = gh("pr", "list", "--limit", "200", "--json",
             "number,closingIssuesReferences,headRefName,isCrossRepository")
    for pr in prs:
        if pr["isCrossRepository"] or not pr["headRefName"].startswith(job["author"].lower() + "/"):
            continue
        if any(i["number"] == job["number"] for i in pr["closingIssuesReferences"]):
            job["pr"] = pr["number"]
            return pull(job)


def work_missing(job, pr):
    if not re.search(rf"(?m)^Reviewed-by:[ \t]*{re.escape(job['reviewer'])}[ \t]*\r?$", pr["body"]):
        return f"请将 PR #{pr['number']} 的 Reviewed-by 改为 {job['reviewer']}"
    comments = gh("issue", "view", str(job["number"]), "--json", "comments")["comments"]
    if not any(re.search(rf"(?:#|/pull/){pr['number']}\b", c["body"]) for c in comments):
        return f"请在 Issue 回报结果并附 PR #{pr['number']}"
    return ""


def failed_checks(pr):
    """按名称取最新运行，构建和分片重跑期间不沿用上一轮 CI 的失败。"""
    latest = {}
    for index, check in enumerate(pr["statusCheckRollup"]):
        name = check.get("name") or check.get("context")
        outcome = (check.get("conclusion") or check.get("state") or check.get("status") or "").upper()
        if not name or name == "review-gate" or outcome == "SKIPPED":
            continue
        start = check.get("startedAt") or check.get("completedAt") or ""
        # 排队的重跑可能还没有开始时间。
        pending = outcome in ("QUEUED", "PENDING", "IN_PROGRESS", "WAITING", "REQUESTED")
        key = (pending and not start, start, check.get("completedAt") or "", index)
        if name not in latest or key > latest[name][0]:
            latest[name] = (key, outcome, pending, check)
    failures = set()
    for name, (_, outcome, _, check) in latest.items():
        if outcome not in ("FAILURE", "TIMED_OUT", "CANCELLED", "ERROR"):
            continue
        if name in TARGETS:
            try:
                if infrastructure(check, outcome):
                    continue
            except (OSError, subprocess.SubprocessError, ValueError):
                # 未能核实执行机是否接单，下一轮重查。
                continue
        failures.add(name)
    ci = {name: key[1] for name, (key, _, _, _) in latest.items()
          if name in ("ci", "ci-build") or name.startswith("Test changed files (")}
    if any(pending for name, (_, _, pending, _) in latest.items() if name in ci):
        return failures - ci.keys()
    # 新构建完成到分片、汇总开始之间，旧结果仍可能出现在 rollup 中。
    if "ci" in failures and ci["ci"] < max(ci.values()):
        failures.remove("ci")
    failures.difference_update(name for name, start in ci.items() if start < ci.get("ci-build", ""))
    return failures


def checks_need_fix(pr, vote):
    failures = failed_checks(pr)
    if not failures:
        return False
    # 签名失败会阻止自动同步，仍需作者处理。已批准的旧基线先交给 auto-merge。
    if "commit-check" in failures or vote != "approve" or pr["baseRefName"] != "main":
        return True
    comparison = compare_main(pr)
    return not behind_main(pr, comparison) or waiting_for_checks(pr, comparison)


def fix_missing(job, pr, reviewer):
    """退回后核对提交时间。检查重跑或恢复时，同一提交也能继续审查。"""
    cause = job.get("fix_for")
    vote, date = latest_vote(pr, reviewer, changes_only=reviewer == "self")
    if vote == "changes" and pr["commits"][-1]["committedDate"] <= date:
        return True
    if vote == "changes" and cause == "changes":
        return False
    return job["head"] == pr["headRefOid"] and bool(failed_checks(pr))


def recorded_branch(issue):
    """只认当前任务的分支，避免把正文或评论引用的其他任务当作续做目标。"""
    task = re.match(r"\[([^\]]+)\]", issue["title"])
    if not task:
        return None
    pattern = re.compile(rf"(?<![a-zA-Z0-9_-])([a-zA-Z0-9_-]+/{re.escape(task[1])}-[^\s`，。；）)]+)")
    comments = gh("issue", "view", str(issue["number"]), "--json", "comments")["comments"]
    for entry in [*reversed(comments), issue]:
        if match := pattern.search(entry["body"]):
            return match[1]


def branch_slot(issue, branch, job=None):
    match = re.fullmatch(r"(e[1-7])/.+", branch)
    if not match:
        if job is None:
            job = new_task(issue, "未知", None, None)
        job["reason"] = f"无法从分支 {branch} 确定所属槽位"
        block(job, issue)
        return None
    if job is not None:
        job["branch"] = branch
    return match.group(1).upper()


def stage(job, issue, pr):
    if pr["state"] == "MERGED":
        job.update(state="done")
        set_label(issue, None)
        return
    if pr["state"] != "OPEN":
        job.update(reason="PR 未合并就关闭")
        block(job, issue)
        return
    vote = decision(pr, "self" if self_review(issue) else job["reviewer"])
    job["head"] = pr["headRefOid"]
    # 失败记录只由已获批准的自动更新写入，原批准可能沿用自上一次自动同步。
    rebase = vote != "changes" and needs_rebase(pr)
    if rebase and job.get("rebase_head") == job["head"]:
        if job["state"] == "running":
            job.update(state="waiting", reason="等待变基推送")
        return
    if vote == "changes" or rebase or checks_need_fix(pr, vote):
        slot = branch_slot(issue, pr["headRefName"], job)
        if not slot:
            return
        next_stage(job, "fix", slot, rebase_head=job["head"] if rebase else None)
        job["fix_for"] = "changes" if vote == "changes" else "rebase" if rebase else "checks"
        set_label(issue, "in-progress")
        rounds = rejections(pr)
        if vote == "changes" and rounds >= 3:
            alert(f"rework#{job['number']}@{rounds}",
                  f"#{job['number']} 的 PR #{pr['number']} 第 {rounds} 次被退回，请判断是否改做法或重拆")
    elif vote == "approve":
        job.update(state="waiting", reason="", rebase_head=None)
        set_label(issue, "in-review")
    elif self_review(issue):
        # 等待期间发生追加推送或撤回结论，交还作者补审。
        slot = branch_slot(issue, pr["headRefName"], job)
        if not slot:
            return
        next_stage(job, "work", slot)
        job["reason"] = f"请在已有 PR #{pr['number']} 补上最新提交的 /approve self 自审结论"
        set_label(issue, "in-progress")
    else:
        previous = job.get("rebase_head") if job["kind"] == "fix" else None
        next_stage(job, "review", None, rebase_head=previous)
        set_label(issue, "in-review")


def reconcile(job, issue, health, now):
    state = job["state"]
    cleanup(job, now)
    if state in ("blocked", "done"):
        return
    if state == "running":
        result = monitor(job, now)
        if not result:
            return
        record(job, result)
        pool = health[job["pool"]]
        job.update(sid=result.get("sid"), sid_cli=result.get("sid_cli"))
        error = result.get("error")
        if result["code"] and not job["sid"] and not error:
            error = "launch"
        if error not in ("login", "launch", "host"):
            pool["failures"] = 0
        if error not in ("quota", "launch", "login") and pool.pop("probe", False):
            pool.pop("until", None)
        if error == "manual":
            retry(job, pool, error, now, "人工停止")
            store(job)
            return
    if issue is None:
        # 只在 GitHub 明确返回关闭状态时释放，列表分页或网络异常不能假定完成。
        if gh("issue", "view", str(job["number"]), "--json", "state")["state"] == "CLOSED":
            job.update(state="done")
            close_later(job, now)
            store(job)
            labels = gh("issue", "view", str(job["number"]), "--json", "labels")["labels"]
            set_label(dict(number=job["number"], labels={x["name"] for x in labels}), None)
        return
    if "b0" in issue["labels"] or "blocked" in issue["labels"]:
        job.update(state="blocked", reason="等待 B0 处理")
        set_label(issue, "blocked", True)
    elif state == "running" and error == "missing_session" and job.get("sid") and not job.get("timeout"):
        job.update(state="queued", after=0, sid=None, sid_cli=None)
    elif state == "queued":
        if job["kind"] == "review":
            pr = pull(job)
            if pr and not pr["isDraft"] and decision(pr, job["reviewer"]):
                stage(job, issue, pr)
                close_later(job, now)
                store(job)
        # 等待槽位期间，失败的检查可能已经重跑。
        if job["kind"] == "fix" and job.get("fix_for") == "checks":
            pr = pull(job)
            if pr and not pr["isDraft"] and not failed_checks(pr):
                stage(job, issue, pr)
                close_later(job, now)
                store(job)
        return
    else:
        pr = pull(job)
        reviewer = "self" if self_review(issue) else job["reviewer"]
        if state in ("waiting", "manual"):
            if pr and not pr["isDraft"] and (state != "manual" or job["kind"] == "work"
                    or decision(pr, reviewer) or pr["headRefOid"] != job.get("head")):
                stage(job, issue, pr)
                close_later(job, now)
            store(job)
            return
        reason = job.pop("timeout", "")
        if reason:
            error = "hang" if reason.startswith("日志") else "idle"
        rebase_head = job.get("rebase_head") if job["kind"] == "fix" else None
        if not pr or pr["isDraft"]:
            reason = reason or "尚无可审查的 PR，请核实验收、推送并回报 Issue"
        elif job["kind"] == "work" and (missing := work_missing(job, pr)):
            reason = reason or missing
        elif job["kind"] == "review" and not decision(pr, job["reviewer"]):
            reason = reason or "缺少审查结论"
        elif job["kind"] == "fix" and not rebase_head and fix_missing(job, pr, reviewer):
            reason = reason or "修复尚未推送"
        elif (reviewer == "self" and not rebase_head and not decision(pr, reviewer)
              and not failed_checks(pr)):
            reason = reason or f"请在 PR #{pr['number']} 补上最新提交的 /approve self 自审结论"
        elif ((result["code"] == 0 and not reason and error not in ("host", "failed"))
              or (rebase_head and pr["headRefOid"] != rebase_head)):
            stage(job, issue, pr)
            close_later(job, now)
            store(job)
            return
        retry(job, pool, error or "early", now, reason or f"进程退出 {error or result['code']}")
        if job["state"] == "blocked":
            block(job, issue)
        elif job["state"] == "queued" and run("git", "status", "--porcelain", cwd=job["directory"]):
            job["reason"] = "槽位有未提交改动，保留现场，请确认后续做"
            block(job, issue)
    store(job)


def paused(pool):
    return any((STATE / f"pause-{p}").exists() for p in ("all", pool))


def cycle(only=None):
    now = int(time.time())
    config = limits((STATE / "pools.conf").read_text())
    enabled = {pool for pool, limit in config.items() if limit > 0}
    health = {pool: {} for pool in POOLS} | read(HEALTH, {})
    _, reserve = model_config()
    for pool in POOLS:
        reset = STATE / f"reset-{pool}"
        if reset.exists():
            health[pool] = {}
            save(HEALTH, health)
            reset.unlink()
    tasks = [j for j in jobs() if only is None or j["number"] == only]
    issues = {}
    for i in gh("issue", "list", "--limit", "1000", "--json", "number,labels,title,body,milestone"):
        i["labels"] = {x["name"] for x in i["labels"]}
        issues[i["number"]] = i
    for job in tasks:
        try:
            issue = issues.get(job["number"])
            reconcile(job, issue, health, now)
            if issue and job["state"] == "queued" and job["kind"] != "review":
                if job["kind"] == "fix" or job.get("pr"):
                    branch = job.get("branch") or pull(job)["headRefName"]
                else:
                    branch = recorded_branch(issue) or job.get("branch")
                if branch and (slot := branch_slot(issue, branch, job)):
                    if slot != job["slot"]:
                        job.update(slot=slot, sid=None, sid_cli=None)
                    if job["kind"] == "work":
                        job["author"] = slot
                    store(job)
        except (OSError, subprocess.SubprocessError):
            traceback.print_exc()
            # GitHub 结果不确定时，本轮既不重派也不复用对应槽位。
            job["state"] = "running"
        save(HEALTH, health)
    roster = slots()
    busy = {j["slot"] for j in tasks if j["state"] in ("running", "manual")}
    for j in tasks:
        if j["state"] == "running" and j["pool"]:
            config[j["pool"]] -= 1
    free = [s for s in roster if s not in busy and idle(s, alert)]
    if only and not tasks and len(free) < 2:
        print(f"#{only} 等待两个空闲槽位，当前空闲 {free}")
        return

    def choose(preference, review=False, exclude=None):
        order = ("agy", "claude", "codex", "aiproxy") if review else POOLS
        probe = None
        for pool in order:
            h = health[pool]
            if (pool == exclude or preference not in (pool, "any", None) or config[pool] <= 0
                    or paused(pool) or h.get("until", 0) > now or h.get("disabled")):
                continue
            if pool in METERED or pool in reserve:
                query = {"agy": ("agy", "usage"), "claude": ("claude", "-p", "/usage"),
                         "codex": ("python3", "-B", str(HERE / "codex_quota.py"))}[pool]
                try:
                    left = remaining_quota(pool, run(*query, timeout=60),
                                           {pool_model(pool, effort)[0] for effort in EFFORTS} if pool == "agy" else ())
                except (OSError, subprocess.SubprocessError):
                    left = None
                if left is None:
                    alert(f"{pool}@{now // 1800}", f"读不到 {pool} 剩余额度，暂停派发，请检查登录与 CLI")
                keep = reserve.get(pool, (0, 0))
                if left is None or any(have <= floor for have, floor in zip(left, keep)):
                    print(f"{pool} 剩余额度（5 小时, 每周）{left}，停派线 {keep}，30 分钟后再查", flush=True)
                    h.update(probe=True, until=now + 1800)
                    save(HEALTH, health)
                    continue
                h.pop("probe", None)
            if exclude and h.get("probe"):
                probe = probe or pool
                continue
            return pool
        return probe

    def launch(job, pool, slot):
        free.remove(slot)
        if not idle(slot, alert):
            print(f"{slot} 已被占用，推迟 #{job['number']}")
            return
        review = job["kind"] == "review"
        if review and pool == job["original"]:
            reason = "跨池暂无可用名额" if enabled - {pool} else "仅启用作者池"
            note = f"同池审查（降级）：{reason}，使用 {pool} 池的 {slot} 槽位。"
            run("gh", "pr", "comment", str(job["pr"]), "--body", note)
            print(f"#{job['number']} {note}", flush=True)
        # 旧任务没有记录来源，手动改派后无法从当前池推断。
        if job["slot"] != slot or job.get("sid_cli") != session_cli(pool):
            job.update(sid=None, sid_cli=None)
        job.pop("review_note", None)
        job.update(pool=pool, slot=slot)
        if not review:
            job["original"] = pool
            job["self_review"] = self_review(issues[job["number"]])
        if not job.get("sid") and job.get("pr"):
            reviewer = "self" if job.get("self_review") else job["reviewer"]
            _, comment = latest_review(pull(job), reviewer)
            if comment:
                job["review_note"] = comment["body"]
        if health[pool].get("probe"):
            # 仅实际派出的探测任务占用冷却期。
            health[pool].update(until=now + 1800)
            save(HEALTH, health)
        config[pool] -= 1
        set_label(issues[job["number"]], "in-review" if review else "in-progress")
        start(job, job["reviewer"] if review else roster[slot])

    # 先修复，再按 Issue 优先级审查和续做，最后才接新任务：续做的分支已有成果，不能一直让位给审查。
    queued = (j for j in tasks if j["number"] in issues and j["state"] == "queued" and j.get("after", 0) <= now)
    order = {number: rank for rank, number in enumerate(i["number"] for i in sorted(issues.values(), key=priority))}
    for job in sorted(queued, key=lambda j: (j["kind"] != "fix", order[j["number"]])):
        review = job["kind"] == "review"
        slot = job["slot"]
        if review:
            pool = choose(None, True, job["original"])
            candidates = free
            if pool and not health[pool].get("probe"):
                if job.pop("cross_unavailable", None) is not None:
                    store(job)
            else:
                # 冷却到期只允许探测，尚未确认额度恢复。
                if "cross_unavailable" not in job:
                    job["cross_unavailable"] = now
                    store(job)
                # 其他池都要冷却更久时，等待没有意义，直接同池审查。
                others_cooling = all(health[p].get("until", 0) > now + CROSS_WAIT
                                     for p in enabled - {job["original"]})
                can_fallback = others_cooling or now - job["cross_unavailable"] > CROSS_WAIT
                if can_fallback and not job["reviewer"].startswith(job["author"] + "-"):
                    others = [s for s in free if s != job["author"]]
                    fallback = choose(job["original"], True) if others else None
                    if fallback:
                        pool, candidates = fallback, others
                if not pool:
                    continue
            if not candidates:
                continue
            if not job.get("sid") or slot not in candidates:
                awaited = {j["slot"] for j in tasks if j["state"] == "queued" and j["kind"] != "review"}
                others = [s for s in candidates if s != job["author"]]
                slot = next((s for s in others if s not in awaited), (others or candidates)[0])
        else:
            if slot not in free:
                continue
            if job["reviewer"].startswith(slot + "-"):
                if len(roster) < 2:
                    continue
                job["reviewer"] = next(name for s, name in roster.items() if s != slot)
            # 原来的池已停用时由其他池接手，否则任务会一直排队。
            pool = choose(job["pool"] if job["pool"] in enabled else "any")
        if pool:
            launch(job, pool, slot)
    known = {j["number"] for j in tasks if j["state"] not in ("done", "blocked")}
    # 有 PR 等审查时也不接新任务：跨池名额暂缺时，空闲名额留给 10 分钟后的同池审查。
    crowded = (sum(1 for j in tasks if j.get("pr") and j["state"] != "done") >= MAX_OPEN_PRS
               or any(j.get("kind") == "review" and j["state"] == "queued" for j in tasks))
    for issue in sorted(issues.values(), key=priority):
        if not free or len(roster) < 2:
            break
        if only is not None and issue["number"] != only:
            continue
        if issue["number"] in known or not ready(issue, merged):
            continue
        if crowded and (issue.get("milestone") or {}).get("title") != "M0":
            continue
        branch = recorded_branch(issue)
        # 修复和续做固定在分支所属槽位，新任务优先避开有未完成任务的槽位，避免退回的修复排队。
        awaited = {j["author"] for j in tasks if j["state"] not in ("done", "blocked")}
        slot = branch_slot(issue, branch) if branch else next((s for s in free if s not in awaited), free[0])
        if slot not in free:
            continue
        pool = choose(label(issue, "pool/", "any"), "block:B5" in issue["labels"])
        if pool:
            cursor = STATE / "last-reviewer.json"
            reviewer = next_reviewer(roster, slot, read(cursor))
            job = new_task(issue, slot, pool, reviewer)
            if branch:
                job["branch"] = branch
            store(job)
            save(cursor, reviewer)
            launch(job, pool, slot)


def check_nightly():
    """遍历所有已完成的定时运行，按运行 ID 补报错过的失败。"""
    try:
        pages = gh("api", "--paginate", "--slurp",
                   "repos/{owner}/{repo}/actions/workflows/hua-full-checks.yml/runs"
                   "?event=schedule&status=completed&per_page=100")
    except (OSError, subprocess.SubprocessError, ValueError):
        traceback.print_exc()
        return
    for page in pages:
        for item in page["workflow_runs"]:
            if item["conclusion"] in ("failure", "timed_out", "startup_failure"):
                alert(f"nightly#{item['id']}", f"夜间全量检查失败 {item['html_url']}")


def maintenance(only=None):
    if only is not None:
        target = read(STATE / f"issue-{only}.json", {})
        os.environ["HUA_MERGE_ONLY_PR"] = str(target.get("pr", "none"))
    try:
        print(run(HERE.parent / "auto-merge.sh", timeout=240))
    except (OSError, subprocess.SubprocessError):
        traceback.print_exc()
    if only is not None:
        return
    check_nightly()
    for line in run(HERE.parent / "b0-pending.sh").splitlines():
        key, _, text = line.partition(" ")
        alert(key, text)
    now = dt.datetime.now(dt.UTC)
    beijing = now.astimezone(BEIJING)
    updates = [("overview-hour", now.isoformat(timespec="hours"), "--project")]
    if beijing.hour >= 9:
        updates.append(("status-date", beijing.date().isoformat(), "--status"))
    for marker, period, option in updates:
        if read(STATE / marker, "") == period:
            continue
        try:
            print(run(HERE.parent / "progress-report.sh", option, timeout=240))
            save(STATE / marker, period)
        except (OSError, subprocess.SubprocessError):
            traceback.print_exc()
    today = now.date().isoformat()
    if read(STATE / "reported", "") != today:
        print(run(HERE.parent / "progress-report.sh", timeout=240))
        print(run(HERE.parent / "sync-plan.py", timeout=300))
        save(STATE / "reported", today)


def status():
    health = read(HEALTH, {})
    config = limits((STATE / "pools.conf").read_text())
    tasks = jobs()
    for pool in POOLS:
        h = health.get(pool, {})
        count = sum(j["state"] == "running" and j["pool"] == pool for j in tasks)
        until = h.get("until", 0)
        mode = "暂停" if paused(pool) else "可用"
        if h.get("disabled"):
            mode = "启动失败，已停用"
        elif until > time.time():
            mode = f"冷却至 {dt.datetime.fromtimestamp(until):%H:%M}"
        print(f"{pool:8} {count}/{config[pool]} {mode}")
    for j in tasks:
        if j["state"] != "done":
            print(f"#{j['number']} {j['state']} {j['kind']} {j['slot']}/{j['pool']} "
                  f"重试 {j['retries']}/2 {j.get('reason', '')}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("run", "status", "pause", "resume"))
    parser.add_argument("pool", nargs="?", choices=POOLS)
    parser.add_argument("--only", type=int, help="仅派发并跟进指定 Issue，供首次验收")
    args = parser.parse_args()
    if args.only is not None and (args.action != "run" or args.only < 1):
        parser.error("--only 需要 run 和正整数 Issue 编号")
    if args.action == "status":
        return status()
    if args.action in ("pause", "resume"):
        path = STATE / f"pause-{args.pool or 'all'}"
        if args.action == "pause":
            path.touch()
        else:
            path.unlink(missing_ok=True)
            if args.pool:
                (STATE / f"reset-{args.pool}").touch()
        return status()
    pane = os.environ.get("TMUX_PANE")
    target = "#{session_name}" if args.only else "#{session_name}:#{window_index}"
    expected = SESSION if args.only else SESSION + ":0"
    if not pane or run("tmux", "display-message", "-p", "-t", pane, target) != expected:
        parser.error(f"请在 {expected} 运行")
    TASKS.mkdir(exist_ok=True, parents=True)
    with (STATE / "run.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.only and any(j["number"] != args.only and j["state"] not in ("done", "blocked")
                             for j in jobs()):
            parser.error("已有其他活动任务，不切到单任务模式")
        loaded = None
        while True:
            loaded = self_update(loaded)
            for step in (cycle, maintenance):
                try:
                    step(args.only)
                except Exception:
                    traceback.print_exc()
            if args.only and read(STATE / f"issue-{args.only}.json", {}).get("state") in ("done", "blocked"):
                return
            time.sleep(60)


if __name__ == "__main__":
    main()
