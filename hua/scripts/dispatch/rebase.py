"""自动同步只延续已审查文件树的批准，签名及各项检查仍取自新 head。"""

import json
import os
import re
import subprocess
import sys
import time

from common import STATE, gh, read, run, save


def record_path(pr):
    return STATE / f"rebase-{pr['number']}.json"


def reviewed_sync(pr, reviewer):
    """同步及作者重签后的文件树必须等于已审查 head 与指定 main 的无冲突合并结果。"""
    record = read(record_path(pr), {})
    if record.get("reviewer") == reviewer and record.get("tree"):
        head = pr["headRefOid"]
        if record.get("pending") == head:
            # 超时前已经核对过这个提交，记录中的树用于核对同步后的新提交。
            return record
        commit = gh("api", f"repos/{{owner}}/{{repo}}/git/commits/{head}")
        if commit["tree"]["sha"] == record["tree"]:
            return record
    return {}


def review_since(pr, reviewer):
    return reviewed_sync(pr, reviewer).get("since", pr["commits"][-1]["committedDate"])


def package(path):
    """工作区按包比较，其他目录按子树保守比较。"""
    parts = path.split("/")
    for prefix, depth in (("hua/packages/", 4), ("packages/", 3), ("hua/bundle/", 3),
                          ("vendor/im/", 3), ("hua/", 2), ("apps/", 2), ("cloud/", 2),
                          ("vendor/", 2)):
        if path.startswith(prefix):
            return tuple(parts[:depth])
    return (parts[0],)


def independent_update(head, base):
    """从 main 首个未合入提交起算落后时间。无法确认时重新同步。"""
    def touched(start, end):
        paths = run("git", "diff", "--no-renames", "--name-only", "-z", start, end)
        return {package(path) for path in paths.split("\0") if path}

    try:
        fork = run("git", "merge-base", "--all", head, base)
        if len(fork.splitlines()) != 1:
            return False
        dates = run("git", "log", "--first-parent", "--format=%ct", f"{fork}..{base}")
        age = time.time() - min(map(int, dates.splitlines()))
        if not 0 <= age <= 24 * 3600:
            return False
        topic = touched(fork, head)
        main = touched(fork, base)
        return bool(topic and main and topic.isdisjoint(main))
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        print(f"无法确认 main 变更范围，重新同步：{error}", file=sys.stderr)
        return False


def waiting_for_checks(pr, comparison):
    """已决定跳过同步的提交若检查失败，应直接回派修复。"""
    record = read(record_path(pr), {})
    return (record.get("checked_head") == pr["headRefOid"]
            and record.get("checked_base") == comparison.get("base_commit", {}).get("sha"))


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
        print(f"#{number} 自动同步超时，等待重查远端提交：{error}", file=sys.stderr)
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
    sync = reviewed_sync(pr, reviewer)
    since = sync.get("since", pr["commits"][-1]["committedDate"])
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
        tree = run("git", "merge-tree", "--write-tree", head, base)
    except subprocess.CalledProcessError as error:
        if error.returncode != 1:
            raise
        request_fix(pr, engineer)
        return False
    if sync and sync["since"] == since and independent_update(head, base):
        if not waiting_for_checks(pr, comparison):
            save(record_path(pr), dict(sync, checked_head=head, checked_base=base))
        return True
    record = dict(tree=tree, since=since, reviewer=reviewer)
    try:
        run("gh", "pr", "update-branch", number)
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
