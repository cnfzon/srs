"""不需要機器人、網路或 Emulator：python -m unittest discover -s script/tests"""
import ast
import math
import pathlib
import sys
import threading
import time
import unittest

SCRIPT_DIR = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

from robot_guard import ESTOP_SIGNAL, CommandGate, Halted, MotionController

NOW = 1_800_000_000_000


class FakeBoard:
    def __init__(self):
        self.events, self.values = [], {}

    def _put(self, name, value):
        self.events.append((name, value))
        self.values[name] = value

    putBoolean = putNumber = _put

    def triggers(self):
        return [n for n, v in self.events if n.startswith("Cmd_") and n != ESTOP_SIGNAL and v is True]


def command(**overrides):
    return {"id": "c1", "action": "MOVE", "dist": 15, "ts": NOW, **overrides}


class CommandGateTest(unittest.TestCase):
    def setUp(self):
        self.gate = CommandGate(max_move_cm=30)
        self.gate.start(NOW - 60_000)

    def reject(self, cmd, now=NOW):
        ok, reason = self.gate.check(cmd, now)
        self.assertFalse(ok, reason)
        return reason

    def test_accepts_fresh_command_once(self):
        self.assertEqual(self.gate.check(command(), NOW + 100), (True, "OK"))
        self.assertIn("重複", self.reject(command(), NOW + 200))

    def test_rejects_expired(self):
        self.assertIn("過期", self.reject(command(), NOW + 5001))

    def test_rejects_future(self):
        self.assertIn("未來", self.reject(command(ts=NOW + 10_000)))

    def test_rejects_command_from_before_boot(self):
        self.gate.start(NOW)
        self.assertIn("啟動前", self.reject(command(ts=NOW - 1)))

    def test_rejects_everything_before_clock_sync(self):
        ok, _ = CommandGate(max_move_cm=30).check(command(), NOW)
        self.assertFalse(ok)

    def test_rejects_bad_distance(self):
        for dist in (31, -31, 99999, math.inf, math.nan, None, "15", True):
            self.reject(command(dist=dist))

    def test_rejects_malformed(self):
        for cmd in ("Zm9v", None, {}, command(id=""), command(action="RESET"), command(action="X"), command(ts=None)):
            self.reject(cmd)


class MotionControllerTest(unittest.TestCase):
    def setUp(self):
        self.board = FakeBoard()
        self.motion = MotionController(self.board, pulse_s=0.01)

    def test_estop_stays_latched_and_blocks_motion(self):
        self.assertTrue(self.motion.handle_estop({"id": "e1"}))
        time.sleep(0.4)  # 舊版在 0.2 秒後就會解除
        self.assertIs(self.board.values[ESTOP_SIGNAL], True)
        with self.assertRaises(Halted):
            self.motion.fire("Cmd_Move", Set_MoveDist=1)
        self.assertEqual(self.board.triggers(), [])
        self.assertEqual(self.motion.ack_id, "e1")

    def test_same_estop_handled_once(self):
        self.motion.handle_estop({"id": "e1"})
        self.motion.release()
        self.assertFalse(self.motion.handle_estop({"id": "e1"}))
        self.assertTrue(self.motion.handle_estop({"id": "e2"}))

    def test_no_sequence_starts_while_latched(self):
        self.motion.halt()
        self.assertFalse(self.motion.run_sequence("AUTO", lambda: self.fail("不應該執行")))


class RealSequenceTest(unittest.TestCase):
    """直接載入 receive_data.py 裡真正的 AUTO／WORK 函式來測，不是另外寫一份。"""

    NAMES = {"move_to", "pick_and_place", "auto_sequence", "cmd_auto", "work_sequence", "cmd_work"}

    def load(self, target_cx, detected=1):
        board, scale = FakeBoard(), 0.02

        class FastMotion(MotionController):
            def wait(self, seconds):
                super().wait(seconds * scale)

        class FastTime:
            time = staticmethod(lambda: time.time() / scale)

        motion = FastMotion(board, pulse_s=0.001)
        env = {
            "motion": motion, "time": FastTime, "math": math, "log_msg": lambda m: None,
            "global_detected_count": detected, "global_target_cx": target_cx,
            "global_target_cy": 240, "global_robot_pos": 0.0,
        }
        source = (SCRIPT_DIR / "receive_data.py").read_text(encoding="utf-8")
        body = [n for n in ast.parse(source).body if isinstance(n, ast.FunctionDef) and n.name in self.NAMES]
        self.assertEqual({n.name for n in body}, self.NAMES)
        exec(compile(ast.Module(body, []), "receive_data.py", "exec"), env)
        return env, motion, board

    def assert_halts(self, name, start, motion, board, after_s):
        self.assertTrue(start())
        time.sleep(after_s)
        self.assertTrue(motion.is_running(name))
        self.assertTrue(board.triggers(), "急停前應該已經有動作")
        motion.handle_estop({"id": "stop"})
        before = len(board.triggers())
        time.sleep(0.5)  # 等於模擬時間 25 秒
        self.assertEqual(len(board.triggers()), before, "急停後不能再有動作")
        self.assertFalse(motion.is_running(name))
        self.assertIs(board.values[ESTOP_SIGNAL], True)

    def test_estop_interrupts_work_while_moving(self):
        env, motion, board = self.load(target_cx=500)
        self.assert_halts("WORK", env["cmd_work"], motion, board, 0.3)

    def test_estop_interrupts_work_while_picking(self):
        env, motion, board = self.load(target_cx=320)
        self.assert_halts("WORK", env["cmd_work"], motion, board, 0.12)

    def test_estop_interrupts_work_while_waiting_for_target(self):
        env, motion, board = self.load(target_cx=320, detected=0)
        self.assert_halts("WORK", env["cmd_work"], motion, board, 0.1)

    def test_estop_interrupts_auto(self):
        env, motion, board = self.load(target_cx=320)
        self.assert_halts("AUTO", env["cmd_auto"], motion, board, 0.05)

    def test_auto_runs_to_completion_without_estop(self):
        env, motion, board = self.load(target_cx=320)
        env["cmd_auto"]()
        deadline = time.time() + 5
        while motion.is_running("AUTO") and time.time() < deadline:
            time.sleep(0.02)
        self.assertFalse(motion.is_running("AUTO"))
        self.assertEqual(board.values["Set_MoveDist"], 12.0)
        self.assertEqual(
            board.triggers(),
            ["Cmd_DetectObject", "Cmd_Take", "Cmd_Gripper", "Cmd_StandbyRotate", "Cmd_Rotate",
             "Cmd_Gripper", "Cmd_Rotate", "Cmd_Move", "Cmd_DetectObject"],
        )


if __name__ == "__main__":
    unittest.main()
