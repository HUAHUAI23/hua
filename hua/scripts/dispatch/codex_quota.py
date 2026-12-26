"""经 codex app-server 读取 ChatGPT 账户额度，按 claude /usage 的行格式输出已用百分比。"""
import json
import select
import subprocess
import sys
import time


def report(result):
    """把 account/rateLimits/read 的结果转成文本行。账户没有 5 小时窗口时按未使用输出；没有每周窗口时不输出该行。"""
    limits = result["rateLimits"]
    windows = [w for w in (limits.get("primary"), limits.get("secondary")) if w]
    weekly = [w["usedPercent"] for w in windows if (w.get("windowDurationMins") or 0) >= 10080]
    short = [w["usedPercent"] for w in windows if (w.get("windowDurationMins") or 0) < 10080]
    lines = [f"Current session: {max(short, default=0)}% used"]
    if weekly:
        lines.append(f"Current week: {max(weekly)}% used")
    return "\n".join(lines)


def main():
    process = subprocess.Popen(["codex", "app-server"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                               stderr=subprocess.DEVNULL, text=True, bufsize=1)

    def send(message):
        process.stdin.write(json.dumps(message) + "\n")

    try:
        send({"id": 1, "method": "initialize", "params": {"clientInfo": {"name": "hua-dispatch", "version": "1"}}})
        deadline = time.time() + 40
        while time.time() < deadline:
            if not select.select([process.stdout], [], [], 1)[0]:
                continue
            line = process.stdout.readline()
            if not line:
                break
            message = json.loads(line)
            if message.get("id") == 1:
                send({"method": "initialized"})
                send({"id": 2, "method": "account/rateLimits/read"})
            elif message.get("id") == 2:
                if "result" not in message:
                    break
                print(report(message["result"]))
                return 0
        print("读不到 codex 额度", file=sys.stderr)
        return 1
    finally:
        process.kill()


if __name__ == "__main__":
    sys.exit(main())
