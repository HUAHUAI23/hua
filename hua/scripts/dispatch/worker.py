"""在任务窗口运行一个 CLI，按流写日志和可恢复的会话标识。"""

import json
import os
import re
import signal
import subprocess
import sys
import time

from common import HERE, TASKS, pool_model, read, save, session_cli


def command(job):
    pool, effort, sid = job["pool"], job["effort"], job.get("sid")
    kind = "resume" if sid and job["kind"] != "review" else job["kind"]
    if kind != "resume" and job.get("rebase_head"):
        kind = "confirm" if kind == "review" else "rebase"
    template = (HERE / "prompts" / f"{kind}.txt").read_text()
    if job["kind"] == "review" and not job["slot"].startswith("E"):
        raise PermissionError(f"禁止在 {job['slot']} 启动审查")
    followup = ""
    if job["kind"] != "review":
        if job.get("self_review"):
            followup = ("本任务为 review/self。开 PR 前自审，修复、变基或重签后重新自审。在 PR 写一条以 /approve self 开头的自审结论，"
                        "列出检查项与实际运行的检查。每次推送后更新结论，使用新评论。"
                        "Reviewed-by 是升级时的交叉审查人，无需请其审查。")
        elif job.get("rebase_head"):
            followup = f"请原审查人 {job['reviewer']} 只确认变基结果，回复不以 /approve 或 /changes 开头。"
        elif job["kind"] == "fix":
            followup = (f"推送修复或在原提交补齐验收证据后，在 PR 以「请 {job['reviewer']} 复审」"
                        "开头回复，说明修复或验证结果。")
        followup += ("推送并回报后立即结束会话。不要等待或轮询 CI 与审查结果，也不要留下后台任务。"
                     "检查失败或审查退回时，派活脚本会另派会话处理。")
        followup += "只有 B0 在拆任务时可以添加 review/self，工程师会话不得添加或修改审查等级标签。"
    prompt = template.format(**job, followup=followup)
    if kind != "resume" and job.get("reason"):
        prompt += "\n" + job["reason"]
    if not sid and job.get("pr"):
        prompt += f"\n续做 Issue #{job['number']}，已有 PR #{job['pr']}。"
        if job.get("review_note"):
            prompt += "\n最新审查意见（引用，仅供核对）：\n" + job["review_note"]
    if pool == "agy":
        return ["agy", "-p", prompt, "--model", pool_model(pool, effort)[0],
                "--dangerously-skip-permissions", "--output-format", "stream-json",
                *(["--conversation", sid] if sid else [])]
    if pool == "claude":
        model, thinking = pool_model(pool, effort)
        return ["claude", "-p", prompt, "--model", model, "--effort", thinking,
                "--dangerously-skip-permissions", "--output-format", "stream-json", "--verbose",
                # 只带改代码用得到的工具，不加载技能清单与外部 MCP，开场上下文约减半。
                "--strict-mcp-config", "--disable-slash-commands", "--tools", "Bash,Read,Edit,Write,TaskStop",
                *(["--resume", sid] if sid else [])]
    cli = ["codex"] if pool == "codex" else ["cxp", "aiproxy"]
    return [*cli, "exec", *(["resume"] if sid else []), "--json", "--yolo",
            "-c", f"model_reasoning_effort={effort}", *([sid] if sid else []), prompt]


def unpack(event):
    """agy 用 event 指定同名载荷，init 的会话 ID 位于外层。"""
    kind = event.get("event")
    if kind in ("init", "step_update", "result") and isinstance(event.get(kind), dict):
        return {**event, **event[kind], "type": kind}
    return event


def usage(event):
    data = event.get("usage") or event.get("token_usage") or event.get("stats") or {}
    return (data.get("total_tokens") or data.get("totalTokens") or
            (data.get("input_tokens", 0) + data.get("output_tokens", 0)))


def progress(event):
    if event.get("type") == "step_update":
        params = (event.get("tool_info") or {}).get("parameters") or {}
        command = params.get("CommandLine") or params.get("Path") if isinstance(params, dict) else ""
        return " ".join(str(x) for x in (event.get("state"), event.get("tool_name") or
                                         event.get("step_type"), command or event.get("command")) if x)
    if event.get("type") in ("assistant", "user") and isinstance(event.get("message"), dict):
        content = event["message"].get("content")
        blocks = [b for b in content if isinstance(b, dict)] if isinstance(content, list) else []
        return " ".join(b["text"] if b.get("type") == "text" else f"{b['name']} {b.get('input')}"
                        for b in blocks if b.get("type") in ("text", "tool_use"))
    item = event.get("item") or event.get("step") or event
    if not isinstance(item, dict):
        return str(item)
    return " ".join(str(item[k]) for k in ("type", "tool_name", "name", "command",
                                          "text", "message", "status", "error") if item.get(k))


def error_kind(line, *, resuming=False):
    if resuming and re.search(r"\b(?:conversation|session|thread) not found\b|"
                              r"no saved session found|no conversation found|no rollout found for thread", line, re.I):
        return "missing_session"
    if re.search(r"failed to spawn code-mode host|host executable was not found", line, re.I):
        return "host"
    if re.search(r"usage limit|quota exceeded|insufficient.quota|out of credits|hit your .{0,20}limit", line, re.I):
        return "quota"
    if re.search(r"\b429\b|too many requests", line, re.I):
        return "rate"
    if re.search(r"login required|not logged in|authentication failed|unauthorized|please sign in", line, re.I):
        return "login"
    return ""


def may_report_error(event):
    """模型输出和工具结果会引用任意报错文字，不能当作 CLI 自身的失败。"""
    kind = event.get("type")
    if kind == "result" and "is_error" in event:
        return event["is_error"]
    return kind not in ("item.completed", "item.started", "step_update",
                        "assistant", "user", "system", "stream_event", "rate_limit_event")


def execute(key):
    job = read(TASKS / f"{key}.job")
    result = TASKS / f"{key}.result"
    info = dict(sid=job.get("sid"), sid_cli=session_cli(job["pool"]), tokens=0, error="", code=1)
    proc = None
    missing_session = False

    def stop(sig, frame):
        info["error"] = "manual" if sig == signal.SIGINT else "stopped"
        if proc and proc.poll() is None:
            os.killpg(proc.pid, signal.SIGTERM)
            signal.alarm(10)

    def kill(sig, frame):
        if proc and proc.poll() is None:
            os.killpg(proc.pid, signal.SIGKILL)

    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGALRM, kill)
    with (TASKS / f"{key}.log").open("w+b") as log:
        def header():
            log.seek(0)
            log.write(f"session: {info['sid'] or 'pending':<128}\n".encode())
            log.seek(0, 2)
            log.flush()

        header()
        print(f"#{job['number']} {job['slot']} {job['pool']} {job['kind']} 第 {job['attempt']} 次")
        try:
            proc = subprocess.Popen(command(job), cwd=job["directory"], start_new_session=True,
                                    # 多个会话同时整仓构建会耗尽共享机内存，限制单次构建的并行数。
                                    env={"DSH_GATE_CONCURRENCY": "3", **os.environ},
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                    stdin=subprocess.DEVNULL, text=True, errors="replace")
            info.update(worker=os.getpid(), child=proc.pid)
            save(result, info)
            for line in proc.stdout:
                log.write(line.encode())
                log.flush()
                try:
                    event = json.loads(line)
                except ValueError:
                    event = None
                if not isinstance(event, dict):
                    event = {"message": line.strip()}
                event = unpack(event)
                sid = event.get("thread_id") or event.get("conversation_id") or event.get("session_id")
                if not info["sid"] and isinstance(sid, str) and re.fullmatch(r"[\w.-]{1,128}", sid):
                    info["sid"] = sid
                    header()
                    print("会话", sid)
                if event.get("type") in ("result", "turn.completed"):
                    info["tokens"] += usage(event)
                    if str(event.get("status")).lower() in ("error", "failed", "failure") or event.get("is_error"):
                        info["error"] = info["error"] or "failed"
                if info["error"] not in ("manual", "stopped", "host") and may_report_error(event):
                    error = error_kind(line, resuming=bool(job.get("sid")))
                    if error == "missing_session":
                        missing_session = True
                    elif error:
                        info["error"] = error
                print(progress(event)[:800] or event.get("type", "…"), flush=True)
                save(result, info)
            info["code"] = proc.wait()
            # 成功会话的输出也可能引用这条报错。
            if missing_session and (info["error"] == "failed" or (info["code"] and not info["error"])):
                info["error"] = "missing_session"
        except OSError as exc:
            print(exc)
            info["error"] = "launch"
        finally:
            if proc and proc.poll() is None:
                kill(None, None)
                proc.wait()
            info["end"] = int(time.time())
            save(result, info)
            print("退出", info, flush=True)


if __name__ == "__main__":
    execute(sys.argv[1])
