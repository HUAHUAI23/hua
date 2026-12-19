"""派活脚本共用的路径、进程与原子文件操作。"""

import json
import os
from pathlib import Path
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = Path.home() / "pro/hua-mina"
STATE = ROOT / ".hua-dispatch"
LOGS = ROOT / ".hua-logs"
TASKS = LOGS / "tasks"
POOLS = ("codex", "aiproxy", "agy")
AGY_MODEL = STATE / "agy-model"


def agy_family():
    """agy 使用的模型族，由产品负责人在 .hua-dispatch/agy-model 中指定；缺省为 Gemini Neon。"""
    family = AGY_MODEL.read_text().strip() if AGY_MODEL.exists() else ""
    return family or "gemini-4-neon"


def agy_model(effort):
    family = agy_family()
    # Claude 系列只提供 low、medium、high 三档。
    if family.startswith("claude-") and effort == "xhigh":
        effort = "high"
    return f"{family}-{effort}"


def session_cli(pool):
    return "agy" if pool == "agy" else "codex"


def run(*args, cwd=None, timeout=90):
    return subprocess.check_output(args, cwd=cwd, text=True, timeout=timeout).strip()


def read(path, default=None):
    return json.loads(path.read_text()) if path.exists() else default


def save(path, value):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as f:
        json.dump(value, f, ensure_ascii=False)
    os.replace(f.name, path)


def gh(*args):
    return json.loads(run("gh", *args))


def estimate(body):
    import re
    match = re.search(r"估时[：:\s]*(\d+(?:\.\d+)?)\s*人日", body or "")
    return float(match[1]) if match else None
