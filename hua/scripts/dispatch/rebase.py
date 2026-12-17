"""自动变基只延续已审查文件树的批准，签名及各项检查仍取自新 head。"""

import json
import os
import re
import subprocess
import sys

from common import STATE, gh, read, run, save


def record_path(pr):
    return STATE / f"rebase-{pr['number']}.json"


def review_since(pr, reviewer):
    """变基及作者重签后的文件树必须等于已审查 head 与指定 main 的无冲突合并结果。"""
    date = pr["commits"][-1]["committedDate"]
    record = read(record_path(pr), {})
    if record.get("reviewer") == reviewer and record.get("tree"):
        head = pr["headRefOid"]
        if record.get("pending") == head:
            # 超时前已经核对过这个提交，记录中的树用于核对变基后的新提交。
            return record["since"]
        commit = gh("api", f"repos/{{owner}}/{{repo}}/git/commits/{head}")
        if commit["tree"]["sha"] == record["tree"]:
            return record["since"]
    return date


def needs_rebase(pr):
    return read(record_path(pr), {}).get("failed") == pr["headRefOid"]


def compare_main(pr):
    head = pr["headRefOid"]
    return gh("api", f"repos/{{owner}}/{{repo}}/compare/main...{head}?per_page=1")


def behind_main(pr, comparison):
    # 未启用严格分支保护时，落后的 PR 也可能显示 CLEAN 或 UNSTABLE。
    return pr["mergeStateStatus"] == "BEHIND" or comparison.get("behind_by", 0) > 0


def request_fix(pr, engineer):
    number = pr["number"]
    head = pr["headRefOid"]
    message = (f"自动更新 main 失败（{head}）。请 {engineer} 在分支所属槽位变基到最新 "
               "origin/main，解决冲突并签名推送。自动合并已暂停，等待新提交。")
    run("gh", "pr", "comment", str(number), "--body", message)
    save(record_path(pr), {"failed": head})
    print(f"#{number} {message}")


def check_timeout(pr, engineer, record):
    """先记下超时的提交。查询失败时，下一轮 pr view 会重新提供远端 head。"""
    number = str(pr["number"])
    head = pr["headRefOid"]
    save(record_path(pr), dict(record, pending=head))
    try:
        remote = gh("pr", "view", number, "--json", "headRefOid")
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError) as error:
        print(f"#{number} 自动变基超时，等待重查远端提交：{error}", file=sys.stderr)
        return
    if not isinstance(remote, dict) or not remote.get("headRefOid"):
        print(f"#{number} 未取得远端提交，等待重查", file=sys.stderr)
    elif remote["headRefOid"] == head:
        request_fix(pr, engineer)
    else:
        save(record_path(pr), record)
        print(f"#{number} 远端提交已变化，等待新提交的检查")


def ready(pr, reviewer, engineer):
    """返回当前 head 是否可以合并。任何更新都必须等下一轮重新取检查结果。"""
    since = review_since(pr, reviewer)
    approved = False
    for comment in pr["comments"]:
        body = comment["body"]
        if re.match(r"^/changes\s", body):
            approved = False
            since = max(since, comment["createdAt"])
        elif re.match(rf"^/approve\s+{re.escape(reviewer)}(\s|$)", body) and comment["createdAt"] > since:
            approved = True
    if not approved or needs_rebase(pr):
        return False

    dry_run = os.environ.get("DRY_RUN") == "1"
    number = str(pr["number"])
    head = pr["headRefOid"]
    if (pr["mergeStateStatus"] == "DIRTY" or pr["mergeable"] == "CONFLICTING"
            or read(record_path(pr), {}).get("pending") == head):
        if not dry_run:
            request_fix(pr, engineer)
        return False

    comparison = compare_main(pr)
    if not behind_main(pr, comparison):
        return comparison.get("behind_by") == 0 and comparison.get("status") == "ahead"

    if dry_run:
        print(f"#{number} 需要更新 main")
        return False
    base = comparison["base_commit"]["sha"]
    run("git", "fetch", "--quiet", "--no-write-fetch-head", "--no-tags", "origin", base, head)
    try:
        tree = run("git", "merge-tree", "--write-tree", base, head)
    except subprocess.CalledProcessError as error:
        if error.returncode != 1:
            raise
        request_fix(pr, engineer)
        return False
    record = dict(tree=tree, since=since, reviewer=reviewer)
    try:
        run("gh", "pr", "update-branch", number, "--rebase")
    except subprocess.TimeoutExpired:
        check_timeout(pr, engineer, record)
        return False
    except subprocess.CalledProcessError:
        request_fix(pr, engineer)
        return False
    save(record_path(pr), record)
    print(f"已更新 #{number}，等待新提交的检查")
    return False


if __name__ == "__main__":
    sys.exit(0 if ready(json.load(sys.stdin), *sys.argv[1:]) else 1)
