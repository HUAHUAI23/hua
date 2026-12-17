"""tmux 窗口、进程监视、任务日志与重启恢复。"""

import csv
import os
from pathlib import Path
import shlex
import signal
import subprocess
import time

from common import HERE, ROOT, STATE, TASKS, read, run, save
from policy import timeout_reason

SESSION = "hua-dispatch"
PROC = Path("/proc")
STALE_SECONDS = 6 * 3600
COLUMNS = ("key", "number", "kind", "slot", "pool", "effort", "attempt", "start", "end",
           "code", "error", "tokens", "sid")


def store(job):
    save(STATE / f"issue-{job['number']}.json", job)


def jobs():
    return [read(path) for path in sorted(STATE.glob("issue-*.json"))]


def slots():
    result = {}
    for i in range(1, 8):
        slot = f"E{i}"
        directory = ROOT / slot / "hua"
        if (directory / ".git").is_dir():
            name = run("git", "config", "user.name", cwd=directory)
            if name.startswith(slot + "-"):
                result[slot] = name
    return result


def review_clones():
    return [s for s in ("P1", "P2", "P3", "P5") if (ROOT / s / "hua/.git").exists()]


def idle(slot, alert):
    """仅检查没有运行中或人工接管任务的目录，保留所有占用进程。"""
    directory = ROOT / slot / "hua"
    occupied = False
    uptime = time.clock_gettime(time.CLOCK_BOOTTIME)
    ticks = os.sysconf("SC_CLK_TCK")
    for p in PROC.glob("[0-9]*"):
        try:
            if not (p / "cwd").readlink().is_relative_to(directory):
                continue
            occupied = True
            # stat 第 2 字段的进程名可含空格和右括号，第 22 字段是启动时钟滴答数。
            started = int((p / "stat").read_bytes().rsplit(b")", 1)[1].split()[19])
        except (PermissionError, FileNotFoundError, ProcessLookupError):
            continue
        age = uptime - started / ticks
        if age > STALE_SECONDS:
            alert(f"stale@{slot}/{p.name}/{started}",
                  f"{slot} 发现未登记进程 PID {p.name}，已运行 {age / 3600:.1f} 小时，请核查")
    return not occupied and not run("git", "--no-optional-locks", "status", "--porcelain", cwd=directory)


def start(job, name):
    slot = job["slot"]
    directory = ROOT / slot / "hua"
    key = f"{time.time_ns()}-{job['number']}-{job['pool']}"
    job.update(id=name, lower=slot.lower(), directory=str(directory), start=int(time.time()),
               attempt=job["attempt"] + 1, key=key, state="running")
    save(TASKS / f"{key}.job", job)
    store(job)
    # worker 即使非零退出也保留终端。回收时校验窗口标识，防止 tmux 重启后误关。
    cmd = shlex.join(["python3", "-Bu", str(HERE / "worker.py"), key])
    window = run("tmux", "new-window", "-dP", "-F", "#{window_id}", "-t", SESSION,
                 "-c", str(HERE), "-n", f"#{job['number']}-{job['pool']}",
                 f"{cmd}; exec sleep infinity")
    job["windows"].append([window, key, 0])
    store(job)
    print(f"启动 #{job['number']} {job['kind']} {slot}/{job['pool']} {key}")


def close_later(job, now):
    for window in job["windows"]:
        if not window[2]:
            window[2] = now + 1800


def cleanup(job, now):
    for window, key, expiry in job["windows"].copy():
        if not expiry or expiry > now:
            continue
        cmd = subprocess.run(["tmux", "display-message", "-p", "-t", window, "#{pane_start_command}"],
                             text=True, capture_output=True)
        if cmd.returncode == 0 and key in cmd.stdout:
            run("tmux", "kill-window", "-t", window)
        job["windows"].remove([window, key, expiry])
        store(job)


def worker_alive(pid, key):
    try:
        args = Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")
        return key.encode() in args and str(HERE / "worker.py").encode() in args
    except FileNotFoundError:
        return False


def monitor(job, now):
    key = job["key"]
    result = read(TASKS / f"{key}.result", {})
    if result.get("end"):
        return result
    pid = result.get("worker")
    if not pid or not worker_alive(pid, key):
        if now - job["start"] > 60:
            return {**result, "end": now, "code": -1, "error": "early" if pid else "launch"}
        return
    log = TASKS / f"{key}.log"
    committed = int(run("git", "log", "-1", "--format=%ct", cwd=job["directory"]))
    reason = timeout_reason(job, now, log.stat().st_mtime, committed)
    if reason and not job.get("timeout"):
        job["timeout"] = reason
        store(job)
        os.kill(pid, signal.SIGTERM)


def record(job, result):
    path = TASKS / "tasks.csv"
    if path.exists():
        with path.open() as f:
            if any(row["key"] == job["key"] for row in csv.DictReader(f)):
                return
    with path.open("a") as f:
        writer = csv.DictWriter(f, COLUMNS, extrasaction="ignore")
        if not f.tell():
            writer.writeheader()
        writer.writerow({**job, **result})
