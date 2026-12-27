"""不需要機器人、網路或 Emulator：python -m unittest discover -s script/tests"""
import ast
import math
import pathlib
import sys
import tempfile
import time
import unittest

SCRIPT_DIR = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

from robot_guard import ESTOP_SIGNAL, CommandGate, Halted, MotionController, load_limits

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


class LimitsTest(unittest.TestCase):
    def test_defaults_and_overrides(self):
        self.assertEqual(load_limits({}), {"max_move_cm": 30, "operator_timeout_s": 3, "max_travel_cm": 100})
        self.assertEqual(load_limits({"OPERATOR_TIMEOUT_S": "2.5", "MAX_MOVE_CM": ""})["operator_timeout_s"], 2.5)

    def test_rejects_values_that_would_disable_the_protection(self):
        for env in ({"OPERATOR_TIMEOUT_S": "9999"}, {"OPERATOR_TIMEOUT_S": "0"}, {"MAX_TRAVEL_CM": "inf"},
                    {"MAX_TRAVEL_CM": "nan"}, {"MAX_MOVE_CM": "-5"}, {"MAX_MOVE_CM": "三十"}):
            with self.assertRaises(ValueError, msg=env):
                load_limits(env)


class TravelLimitTest(unittest.TestCase):
    def setUp(self):
        self.board = FakeBoard()
        self.motion = MotionController(self.board, pulse_s=0.01, max_travel_cm=100)

    def test_latches_before_exceeding_the_limit(self):
        for _ in range(3):
            self.motion.fire("Cmd_Move", Set_MoveDist=30)
        with self.assertRaises(Halted):
            self.motion.fire("Cmd_Move", Set_MoveDist=30)
        self.assertEqual(self.board.triggers().count("Cmd_Move"), 3, "超過上限的那次不能送出")
        self.assertEqual((self.motion.halted, self.motion.halt_reason), (True, "MOVE_LIMIT"))
        self.assertIs(self.board.values[ESTOP_SIGNAL], True)
        self.motion.release()
        self.assertEqual(self.motion.travel_cm, 0)
        self.motion.fire("Cmd_Move", Set_MoveDist=30)

    def test_counts_the_larger_interpretation(self):
        self.motion.fire("Cmd_Move", Set_MoveDist=20)   # 相對 20、絕對 20
        self.motion.fire("Cmd_Move", Set_MoveDist=-20)  # 相對 20、絕對座標則是 40
        self.assertEqual(self.motion.travel_cm, 60)

    def test_nan_is_blocked(self):
        with self.assertRaises(Halted):
            self.motion.fire("Cmd_Move", Set_MoveDist=math.nan)


class OperatorHeartbeatTest(unittest.TestCase):
    def setUp(self):
        self.board = FakeBoard()
        self.motion = MotionController(self.board, operator_timeout_s=0.3)

    def test_only_fresh_heartbeats_count(self):
        self.assertFalse(self.motion.operator_alive)
        for sent in (NOW - 400, NOW + 10_000, None, "x", True):  # 過期、未來、格式錯誤
            self.assertFalse(self.motion.operator_seen(sent, NOW))
        self.assertFalse(self.motion.operator_seen(NOW, None), "對時前不能算數")
        self.assertTrue(self.motion.operator_seen(NOW, NOW + 50))
        self.assertTrue(self.motion.operator_alive)
        self.assertFalse(self.motion.operator_seen(NOW, NOW + 60), "重連後重送的同一筆不能算數")
        time.sleep(0.35)
        self.assertFalse(self.motion.operator_alive)

    def test_sequence_needs_operator_but_does_not_latch(self):
        self.assertFalse(self.motion.run_sequence("WORK", lambda: self.fail("不應該執行")))
        self.assertFalse(self.motion.halted)

    def test_idle_robot_is_not_latched(self):
        self.motion.operator_seen(NOW, NOW)
        self.assertTrue(self.motion.run_sequence("AUTO", lambda: None))
        time.sleep(0.6)
        self.assertFalse(self.motion.halted, "程序已經結束，操作員離開不需要鎖定")


class LatchFileTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = pathlib.Path(folder.name) / "latch"

    def boot(self):
        return MotionController(FakeBoard(), latch_path=self.path)

    def test_restart_without_network_stays_latched_until_released(self):
        self.assertFalse(self.boot().halted)
        self.boot().halt(reason="LINK_LOST")
        rebooted = self.boot()
        self.assertEqual((rebooted.halted, rebooted.halt_reason), (True, "LINK_LOST"))
        rebooted.halt("e1")
        self.assertEqual(rebooted.halt_reason, "LINK_LOST", "保留最初的原因")
        self.assertTrue(rebooted.release())
        self.assertFalse(self.boot().halted)

    def test_damaged_file_still_latches(self):
        self.path.write_text("", encoding="utf-8")
        self.assertTrue(self.boot().halted)


class RealSequenceTest(unittest.TestCase):
    """直接載入 receive_data.py 裡真正的 AUTO／WORK 函式來測，不是另外寫一份。"""

    NAMES = {"move_to", "pick_and_place", "auto_sequence", "cmd_auto", "work_sequence", "cmd_work"}

    def load(self, target_cx, detected=1, operator_timeout_s=60, max_travel_cm=1000):
        board, scale = FakeBoard(), 0.02

        class FastMotion(MotionController):
            def wait(self, seconds):
                super().wait(seconds * scale)

        class FastTime:
            time = staticmethod(lambda: time.time() / scale)

        motion = FastMotion(board, pulse_s=0.001, operator_timeout_s=operator_timeout_s, max_travel_cm=max_travel_cm)
        motion.operator_seen(NOW, NOW)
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

    def assert_stops_by_itself(self, name, motion, board, reason):
        deadline = time.time() + 5
        while not motion.halted and time.time() < deadline:
            time.sleep(0.01)
        self.assertEqual(motion.halt_reason, reason)
        before = len(board.triggers())
        self.assertGreater(before, 0, "停下前應該已經有動作")
        motion.operator_seen(NOW + 60_000, NOW + 60_000)  # 連線恢復
        time.sleep(0.5)
        self.assertEqual(len(board.triggers()), before, "連線恢復也不能自己繼續")
        self.assertFalse(motion.is_running(name))
        self.assertTrue(motion.halted)
        self.assertIs(board.values[ESTOP_SIGNAL], True)

    def test_lost_operator_stops_and_latches_work(self):
        env, motion, board = self.load(target_cx=500, operator_timeout_s=0.3)
        self.assertTrue(env["cmd_work"]())
        self.assert_stops_by_itself("WORK", motion, board, "LINK_LOST")

    def test_lost_operator_stops_and_latches_auto(self):
        env, motion, board = self.load(target_cx=320, operator_timeout_s=0.1)
        self.assertTrue(env["cmd_auto"]())
        self.assert_stops_by_itself("AUTO", motion, board, "LINK_LOST")

    def test_travel_limit_stops_and_latches_work(self):
        env, motion, board = self.load(target_cx=500, max_travel_cm=100)
        self.assertTrue(env["cmd_work"]())
        self.assert_stops_by_itself("WORK", motion, board, "MOVE_LIMIT")
        self.assertLessEqual(motion.travel_cm, 100)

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
