"""在 Firebase Emulator 上測試機器人端的連線行為。執行方式：pnpm test:robot

沒有 Emulator 時自動略過；設定 REQUIRE_EMULATOR=1 則改為失敗，CI 才不會漏測。
重點：重啟、斷線重連、默默斷網之後，舊指令不能重做，自動程序要停下，急停仍要有效。
"""
import json
import os
import pathlib
import socket
import sys
import tempfile
import threading
import time
import unittest
import urllib.request

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

EMULATOR = ("127.0.0.1", 9000)


def emulator_up():
    try:
        socket.create_connection(EMULATOR, 1).close()
        return True
    except OSError:
        return False


class Proxy:
    """機器人與 Emulator 之間的轉接，用來模擬兩種斷網。"""

    def __init__(self):
        self.mode, self.pairs, self.dead = "up", [], set()
        server = socket.create_server(("127.0.0.1", 0))
        self.port = server.getsockname()[1]
        threading.Thread(target=self._serve, args=(server,), daemon=True).start()

    def _serve(self, server):
        while True:
            client, _ = server.accept()
            if self.mode == "cut":
                client.close()
                continue
            pair = (client, socket.create_connection(EMULATOR))
            self.pairs.append(pair)
            if self.mode == "silent":
                self.dead.add(pair)
            for src, dst in (pair, pair[::-1]):
                threading.Thread(target=self._pump, args=(src, dst, pair), daemon=True).start()

    def _pump(self, src, dst, pair):
        try:
            while data := src.recv(65536):
                if pair not in self.dead:
                    dst.sendall(data)
        except OSError:
            pass
        for s in pair:
            s.close()

    def cut(self):
        """拔線：連線立刻中斷，程式會收到錯誤。"""
        self.mode = "cut"
        for pair in self.pairs:
            for s in pair:
                try:
                    s.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
        self.pairs.clear()

    def go_silent(self):
        """默默斷網：連線看起來還在，但再也沒有資料。恢復後舊連線也不會復活。"""
        self.mode = "silent"
        self.dead.update(self.pairs)

    def restore(self):
        self.mode = "up"


class Cloud:
    """直接讀寫 Emulator，不經過 Proxy：機器人斷網時，操作員那端仍然正常。"""

    def __init__(self, namespace):
        self.url = f"http://{EMULATOR[0]}:{EMULATOR[1]}/command_bridge/%s.json?ns={namespace}"

    def _request(self, method, path, value=None):
        body = None if value is None else json.dumps(value).encode()
        request = urllib.request.Request(
            self.url % path, data=body, method=method, headers={"Authorization": "Bearer owner"})
        with urllib.request.urlopen(request, timeout=5) as response:
            return json.loads(response.read())

    def get(self, path):
        return self._request("GET", path)

    def set(self, path, value):
        return self._request("PUT", path, value)

    def send(self, cmd_id, age_ms=0, dist=5):
        self.set("action_cmd", {
            "id": cmd_id, "action": "MOVE", "dist": dist, "ts": int(time.time() * 1000) - age_ms, "uid": "op"})

    def estop(self, estop_id):
        self.set("estop_cmd", {"id": estop_id, "ts": 1, "uid": "op"})


class Operator:
    """開著遠端操作頁的操作員：持續送心跳，直到離開。"""

    def __init__(self, cloud):
        self.cloud, self.gone = cloud, threading.Event()
        threading.Thread(target=self._beat, daemon=True).start()

    def _beat(self):
        while not self.gone.wait(0.3):
            self.cloud.set("operator_heartbeat", {"uid": "op", "ts": {".sv": "timestamp"}})


@unittest.skipUnless(emulator_up() or os.environ.get("REQUIRE_EMULATOR"), "需要 Firebase Emulator")
class RobotLinkTest(unittest.TestCase):
    def setUp(self):
        import firebase_admin
        from robot_link import HTTP_TIMEOUT_S
        self.assertTrue(emulator_up(), "找不到 Firebase Emulator")
        self.proxy = Proxy()
        os.environ["FIREBASE_DATABASE_EMULATOR_HOST"] = f"127.0.0.1:{self.proxy.port}"
        # 每個測試用自己的資料庫，互不干擾
        namespace = f"demo-srs-{self._testMethodName.replace('_', '-')}-{int(time.time())}"
        app = firebase_admin.initialize_app(
            options={"databaseURL": f"https://{namespace}.firebaseio.com", "httpTimeout": HTTP_TIMEOUT_S})
        self.addCleanup(firebase_admin.delete_app, app)
        self.cloud = Cloud(namespace)
        folder = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(folder.cleanup)
        self.latch = pathlib.Path(folder.name) / "latch"

    def boot(self):
        """相當於重新啟動機器人程式。"""
        from robot_guard import CommandGate, MotionController
        from robot_link import RobotLink
        from test_robot_guard import FakeBoard
        board = FakeBoard()
        motion = MotionController(board, operator_timeout_s=2, latch_path=self.latch)
        link = RobotLink(
            motion, CommandGate(max_move_cm=30), lambda a, d: motion.fire("Cmd_Move", Set_MoveDist=d),
            listen_timeout_s=4)
        link.start()
        return board, motion

    def robot_state(self):
        """機器人回報的狀態。值是空的欄位不會存進資料庫，所以要用 get 讀。"""
        return self.cloud.get("robot_state") or {}

    def until(self, check, timeout=15):
        deadline = time.time() + timeout
        while time.time() < deadline:
            if check():
                return True
            time.sleep(0.05)
        return False

    def start_work(self, motion):
        def work():
            while True:
                motion.fire("Cmd_Take")
                motion.wait(0.1)
        self.assertTrue(self.until(lambda: motion.operator_alive), "收不到操作端心跳")
        self.assertTrue(motion.run_sequence("WORK", work))
        time.sleep(0.5)
        self.assertTrue(motion.is_running("WORK"))

    def assert_stopped(self, board, motion, reason):
        self.assertTrue(self.until(lambda: motion.halted, timeout=4), "必須在期限內自動停下")
        self.assertEqual(motion.halt_reason, reason)
        self.assertIs(board.values["Cmd_EmergencyStop"], True)
        time.sleep(0.3)
        before = len(board.triggers())
        time.sleep(1)
        self.assertEqual(len(board.triggers()), before, "停下後不能再有動作")

    def test_commands_restart_and_reconnect(self):
        # 1. 啟動前留下的指令不執行；新的指令會執行一次
        self.cloud.send("old", age_ms=1000)
        board, motion = self.boot()
        time.sleep(1.5)
        self.assertEqual(board.triggers(), [], "重啟後不能執行舊指令")
        self.cloud.send("fresh")
        self.assertTrue(self.until(lambda: board.triggers() == ["Cmd_Move"]))

        # 2. 過期與超出距離的指令不執行
        self.cloud.send("stale", age_ms=6000)
        self.cloud.send("far", dist=99999)
        time.sleep(1)
        self.assertEqual(board.triggers(), ["Cmd_Move"])

        # 3. 斷網 6 秒再恢復：不重做舊指令，而且還收得到急停
        self.proxy.cut()
        time.sleep(6)
        self.proxy.restore()
        self.cloud.estop("e1")
        self.assertTrue(self.until(lambda: motion.halted), "斷網恢復後急停必須有效")
        self.assertEqual(board.triggers(), ["Cmd_Move"], "重新連線不能重做上一筆指令")

        # 4. 機器人回報確認；鎖定期間拒絕新指令
        self.assertTrue(self.until(lambda: self.robot_state().get("estop_ack_id") == "e1"))
        self.cloud.send("blocked")
        time.sleep(1)
        self.assertEqual(board.triggers(), ["Cmd_Move"])

        # 5. 急停中重啟：就算本機紀錄不見了，也會依資料庫維持鎖定
        self.latch.unlink()
        board2, motion2 = self.boot()
        self.assertTrue(motion2.halted, "重啟不能自動解除急停")
        self.assertIs(board2.values["Cmd_EmergencyStop"], True)

    def test_silent_network_loss(self):
        Operator(self.cloud)  # 操作員全程都在線上，斷的是機器人這端
        board, motion = self.boot()
        self.start_work(motion)

        self.proxy.go_silent()
        self.assert_stopped(board, motion, "LINK_LOST")

        # 恢復連線：重新收得到心跳並回報原因，但不能自己解除
        self.proxy.restore()
        self.assertTrue(self.until(lambda: motion.operator_alive, 20), "默默斷網後監聽必須自己重連")
        self.assertTrue(self.until(lambda: self.robot_state().get("halt_reason") == "LINK_LOST"))
        self.assertTrue(motion.halted)

        # 現場解除後，指令與急停都要恢復正常
        self.assertTrue(motion.release())
        self.cloud.send("after")
        self.assertTrue(self.until(lambda: board.triggers()[-1] == "Cmd_Move"))
        self.cloud.estop("e2")
        self.assertTrue(self.until(lambda: motion.halted), "默默斷網後急停必須有效")
        self.assertEqual(motion.halt_reason, "ESTOP")

    def test_operator_leaves_while_network_is_fine(self):
        operator = Operator(self.cloud)
        board, motion = self.boot()
        self.start_work(motion)
        operator.gone.set()
        self.assert_stopped(board, motion, "LINK_LOST")

    def test_estop_works_without_listeners(self):
        """監聽全部失效時，每秒的主動查詢仍要能收到急停。"""
        from robot_link import RobotLink
        listen, RobotLink.listen_forever = RobotLink.listen_forever, lambda *args: None
        try:
            _, motion = self.boot()
        finally:
            RobotLink.listen_forever = listen
        self.cloud.estop("e1")
        self.assertTrue(self.until(lambda: motion.halted, 5))


if __name__ == "__main__":
    unittest.main()
