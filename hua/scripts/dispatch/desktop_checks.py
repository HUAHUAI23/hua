"""桌面打包由三台执行机独立完成。只有实际执行后的失败才回派作者。"""

import datetime as dt
import json
import os
import re
import subprocess
import sys

from common import STATE, gh, run

TARGETS = ("Unsigned win-x64", "Unsigned mac-arm64", "Unsigned mac-x64")
MACS = TARGETS[1:]
JOBS = "repos/{owner}/{repo}/actions/jobs"


def infrastructure(check, outcome):
    """兼容 check-runs 和 PR 的 statusCheckRollup。排队时也可能已有 started_at。"""
    if outcome in ("CANCELLED", "STARTUP_FAILURE", "STALE"):
        return True
    if outcome not in ("FAILURE", "TIMED_OUT", "ERROR"):
        return False
    match = re.search(r"/job/(\d+)", check.get("detailsUrl") or "")
    job_id = match[1] if match else check.get("id")
    if not job_id:
        return False
    job = gh("api", f"{JOBS}/{job_id}")
    return job.get("runner_id") in (0, None) and job.get("steps") == []


def long_queue(check):
    job = gh("api", f"{JOBS}/{check['id']}")
    if job["status"] != "queued" or job["runner_id"]:
        return False
    created = dt.datetime.fromisoformat(job["created_at"].replace("Z", "+00:00"))
    return dt.datetime.now(dt.timezone.utc) - created > dt.timedelta(hours=1)


def unassigned(check):
    job = gh("api", f"{JOBS}/{check['id']}")
    return not job.get("runner_id") and job.get("steps") == []


def retry_once(head, check):
    # auto-merge.lock 串行化同一主机上的调度器与 keepalive。
    marker = STATE / f"desktop-retry-{head}-{check['name'].split()[-1]}"
    if not marker.exists() and os.getenv("DRY_RUN") != "1":
        run("gh", "api", f"{JOBS}/{check['id']}/rerun", "-X", "POST")
        marker.touch()


def ready(head, data):
    checks = data["check_runs"]
    if (data.get("total_count") or 0) > len(checks):
        return False
    latest = {}
    for check in checks:
        name = check["name"]
        if name in TARGETS and check.get("conclusion") != "skipped":
            if name not in latest or check["id"] > latest[name]["id"]:
                latest[name] = check
    if not latest:
        return True

    blocked = len(latest) != len(TARGETS)
    waived = []
    mac_passed = any((latest[name].get("conclusion") or "").upper() == "SUCCESS" for name in MACS if name in latest)
    for name, check in latest.items():
        if check["status"] == "completed":
            outcome = (check.get("conclusion") or "").upper()
            if outcome == "SUCCESS":
                continue
            # GitHub 没有空闲的 Mac 执行机时，另一种 Mac 已实际通过即可合并。交付安装包仍由主干打包验证全部平台。
            if name in MACS and outcome == "CANCELLED" and mac_passed and unassigned(check):
                waived.append(f"{name} 未分到执行机")
                continue
            if infrastructure(check, outcome):
                retry_once(head, check)
        elif name in MACS and check["status"] == "queued" and long_queue(check):
            waived.append(f"{name} 排队超过 60 分钟仍未开始")
            continue
        blocked = True
    if blocked:
        return False
    if waived:
        print("、".join(waived) + "，已按规则跳过等待")
    return True


if __name__ == "__main__":
    try:
        sys.exit(0 if ready(sys.argv[1], json.load(sys.stdin)) else 1)
    except (OSError, subprocess.SubprocessError, ValueError, KeyError):
        sys.exit(1)
