"""用临时进程目录验证槽位占用与 B0 提醒。"""

from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from controller import alert
from runtime import idle


class Idle(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(dir=Path.cwd())))
        self.proc = self.root / "proc"
        self.log = self.root / "b0-alerts.log"
        self.enterContext(patch("controller.LOGS", self.root))
        self.enterContext(patch("runtime.ROOT", self.root))
        self.enterContext(patch("runtime.PROC", self.proc))
        self.enterContext(patch("runtime.time.clock_gettime", return_value=30000))
        self.enterContext(patch("runtime.os.sysconf", return_value=100))
        self.git = self.enterContext(patch("runtime.run", return_value=""))

    def process(self, slot, pid, seconds):
        path = self.proc / str(pid)
        path.mkdir(parents=True, exist_ok=True)
        if not (path / "cwd").is_symlink():
            (path / "cwd").symlink_to(self.root / slot / "hua/packages")
        ticks = (30000 - seconds) * 100
        (path / "stat").write_text(f"{pid} (test ) worker) S " + "0 " * 18 + f"{ticks} 0\n")

    def test_young_process_blocks_without_alert_and_other_slots_are_ignored(self):
        self.process("E1", 10, 6 * 3600)
        self.process("E2", 11, 7 * 3600)
        self.assertFalse(idle("E1", alert))
        self.git.assert_not_called()
        self.assertTrue(idle("E3", alert))
        self.assertFalse(self.log.exists())

    def test_old_process_alerts_once_per_start_even_with_other_occupants(self):
        self.process("P1", 10, 60)
        self.process("P1", 11, 6 * 3600 + 1)
        for _ in range(2):
            self.assertFalse(idle("P1", alert))
        lines = self.log.read_text().splitlines()
        self.assertEqual(len(lines), 1)
        self.assertIn("P1", lines[0])
        self.assertIn("PID 11", lines[0])
        self.process("P1", 11, 7 * 3600)
        self.assertFalse(idle("P1", alert))
        self.assertEqual(len(self.log.read_text().splitlines()), 2)
