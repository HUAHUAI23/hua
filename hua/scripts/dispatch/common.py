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
POOLS = ("codex", "aiproxy", "agy", "claude")
# 可在派发前查询剩余额度、并按任务强度选择模型的池。
METERED = ("agy", "claude")
# 可设停派线的池；codex 只在设了停派线时查询额度，且不在 models.conf 里配模型。
QUOTA = (*METERED, "codex")
EFFORTS = ("low", "medium", "high", "xhigh")
MODELS = STATE / "models.conf"
DEFAULT_MODELS = {
    ("agy", "low"): ("gemini-helium-medium", None),
    ("agy", "medium"): ("gemini-helium-high", None),
    ("agy", "high"): ("gemini-4-carbon-high", None),
    ("agy", "xhigh"): ("gemini-4-carbon-high", None),
    ("claude", "low"): ("claude-sonnet-5-6", "medium"),
    ("claude", "medium"): ("claude-sonnet-5-6", "high"),
    ("claude", "high"): ("claude-opus-5-6", "high"),
    ("claude", "xhigh"): ("claude-opus-5-6", "xhigh"),
}


def model_config(text=None):
    """解析 models.conf，返回各池按强度选用的 (模型, 思考强度) 与保留额度百分比。

    每行为「池 任务强度 模型 [思考强度]」或「reserve 池 5小时窗口百分比 每周百分比」。agy 的思考强度写在模型标识里，不填第四列。
    """
    if text is None:
        text = MODELS.read_text() if MODELS.exists() else ""
    models, reserve = {}, {}
    for line in text.splitlines():
        parts = line.partition("#")[0].split()
        if not parts:
            continue
        if parts[0] == "reserve" and len(parts) == 4 and parts[1] in QUOTA and all(p.isdigit() for p in parts[2:]):
            reserve[parts[1]] = (int(parts[2]), int(parts[3]))
        elif (parts[0] in METERED and len(parts) == (4 if parts[0] == "claude" else 3)
              and parts[1] in EFFORTS):
            models[parts[0], parts[1]] = (parts[2], parts[3] if len(parts) == 4 else None)
        else:
            raise ValueError(f"models.conf 无效行 {line}")
    return models, reserve


def pool_model(pool, effort):
    """返回 (模型, 思考强度)，未配置时使用 DEFAULT_MODELS。"""
    models, _ = model_config()
    return models.get((pool, effort)) or DEFAULT_MODELS[pool, effort]


def session_cli(pool):
    return pool if pool in METERED else "codex"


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
    """返回人日。估时以小时填写，每人日折算为 2 小时，旧任务仍可用人日。"""
    import re
    match = re.search(r"估时[：:\s]*(\d+(?:\.\d+)?)\s*(人日|小时)", body or "")
    return float(match[1]) / (2 if match[2] == "小时" else 1) if match else None
