"""在 Firebase Emulator 上測試機器人端的連線行為（沒有 Emulator 時自動略過）。

重點：重啟、斷線重連、斷網較久之後，舊指令不能重做，急停仍要有效。
"""
import os
import pathlib
import socket
import sys
import threading
import time
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

EMULATOR = ("127.0.0.1", 9000)
PROXY_PORT = 9001


def emulator_up():
    try:
        socket.create_connection(EMULATOR, 1).close()
        return True
    except OSError:
        return False


class Proxy:
    """可以隨時「拔線」的轉接，用來模擬斷網。"""

    def __init__(self):
        self.up, self.pairs = True, []
        server = socket.socket()
        server.bind(("127.0.0.1", PROXY_PORT))
        server.listen(50)
        threading.Thread(target=self._serve, args=(server,), daemon=True).start()

    def _serve(self, server):
        while True:
            client, _ = server.accept()
            if not self.up:
                client.close()
                continue
            upstream = socket.create_connection(EMULATOR)
            self.pairs.append((client, upstream))
            for a, b in ((client, upstream), (upstream, client)):
                threading.Thread(target=self._pump, args=(a, b), daemon=True).start()

    @staticmethod
    def _pump(src, dst):
        try:
            while data := src.recv(65536):
                dst.sendall(data)
        except OSError:
            pass
        for s in (src, dst):
            s.close()

    def cut(self):
        self.up = False
        for pair in self.pairs:
            for s in pair:
                try:
                    s.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
        self.pairs.clear()


@unittest.skipUnless(emulator_up(), "需要 Firebase Emulator")
class RobotLinkTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        os.environ["FIREBASE_DATABASE_EMULATOR_HOST"] = f"127.0.0.1:{PROXY_PORT}"
        import firebase_admin
        from firebase_admin import db
        cls.db, cls.proxy = db, Proxy()
        firebase_admin.initialize_app(options={"databaseURL": "https://demo-srs-link-default-rtdb.firebaseio.com"})

    def boot(self):
        """相當於重新啟動機器人程式。"""
        from robot_guard import CommandGate, MotionController
        from robot_link import RobotLink
        from test_robot_guard import FakeBoard
        board = FakeBoard()
        motion = MotionController(board)
        link = RobotLink(motion, CommandGate(max_move_cm=30), lambda a, d: motion.fire("Cmd_Move", Set_MoveDist=d))
        link.start()
        return board, motion

    def send(self, cmd_id, age_ms=0, **extra):
        self.db.reference("command_bridge/action_cmd").set(
            {"id": cmd_id, "action": "MOVE", "dist": 5, "ts": int(time.time() * 1000) - age_ms, "uid": "op", **extra})

    def until(self, check, timeout=12):
        deadline = time.time() + timeout
        while time.time() < deadline:
            if check():
                return True
            time.sleep(0.05)
        return False

    def test_lifecycle(self):
        bridge = self.db.reference("command_bridge")
        bridge.delete()

        # 1. 啟動前留下的指令不執行；新的指令會執行一次
        self.send("old", age_ms=1000)
        board, motion = self.boot()
        time.sleep(1.5)
        self.assertEqual(board.triggers(), [], "重啟後不能執行舊指令")
        self.send("fresh")
        self.assertTrue(self.until(lambda: board.triggers() == ["Cmd_Move"]))

        # 2. 過期與超出距離的指令不執行
        self.send("stale", age_ms=6000)
        self.send("far", dist=99999)
        time.sleep(1)
        self.assertEqual(board.triggers(), ["Cmd_Move"])

        # 3. 斷網 6 秒再恢復：不重做舊指令，而且還收得到急停
        self.proxy.cut()
        time.sleep(6)
        self.proxy.up = True
        self.assertTrue(self.until(lambda: self._try(lambda: bridge.child("estop_cmd").set({"id": "e1", "ts": 1, "uid": "op"}))))
        self.assertTrue(self.until(lambda: motion.halted), "斷網恢復後急停必須有效")
        self.assertEqual(board.triggers(), ["Cmd_Move"], "重新連線不能重做上一筆指令")

        # 4. 機器人回報確認；鎖定期間拒絕新指令
        self.assertTrue(self.until(lambda: (bridge.child("robot_state").get() or {}).get("estop_ack_id") == "e1"))
        self.send("blocked")
        time.sleep(1)
        self.assertEqual(board.triggers(), ["Cmd_Move"])

        # 5. 急停中重啟：維持鎖定
        board2, motion2 = self.boot()
        self.assertTrue(motion2.halted, "重啟不能自動解除急停")
        self.assertIs(board2.values["Cmd_EmergencyStop"], True)

    @staticmethod
    def _try(action):
        try:
            action()
            return True
        except Exception:
            return False


if __name__ == "__main__":
    unittest.main()
