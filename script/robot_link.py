"""機器人端與 Firebase Realtime Database 的連線：對時、收指令、回報狀態。

receive_data.py（真機）和 simulate_robot.py（模擬）共用這個檔案。
"""
import threading
import time

from firebase_admin import db

from robot_guard import CommandGate, Halted

SERVER_TIMESTAMP = {".sv": "timestamp"}
HEARTBEAT_S = 1.0
RESYNC_S = 60.0


class RobotLink:
    def __init__(self, motion, gate: CommandGate, execute, log=lambda msg: None, simulated=False):
        self.motion = motion
        self.gate = gate
        self.execute = execute  # execute(action, dist)
        self.log = log
        self.simulated = simulated
        self._offset_ms = None
        self._bridge = db.reference("command_bridge")

    def server_now_ms(self):
        if self._offset_ms is None:
            return None
        return int(time.time() * 1000) + self._offset_ms

    def start(self):
        """對時失敗會丟出例外：對不到時間就不應該開始接收指令。"""
        self._sync_clock()
        self._restore_estop()
        self.gate.start(self.server_now_ms())
        # 急停與一般指令分開監聽，急停不會被後來的指令蓋掉
        self.listen_forever("command_bridge/estop_cmd", self._on_estop)
        self.listen_forever("command_bridge/action_cmd", self._on_action)
        threading.Thread(target=self._heartbeat, daemon=True).start()

    # ---- 對時 ----
    def _sync_clock(self):
        ref = self._bridge.child("robot_clock")
        before = time.time() * 1000
        ref.set(SERVER_TIMESTAMP)
        after = time.time() * 1000
        self._offset_ms = int(ref.get() - (before + after) / 2)

    # ---- 急停狀態跨重啟保留 ----
    def _restore_estop(self):
        state = self._bridge.child("robot_state").get() or {}
        self.motion.ack_id = state.get("estop_ack_id")
        if state.get("estop_latched"):
            self.motion.halt(self.motion.ack_id)
            self.log("E-STOP: 上次關閉前為急停狀態，維持鎖定")

    # ---- 監聽 ----
    def listen_forever(self, path, handler):
        """firebase_admin 的監聽執行緒遇到斷網會直接結束，所以要自己重新監聽。"""
        def safe_handler(event):
            try:
                handler(event.data)
            except Exception as exc:
                self.log(f"LINK: 處理 {path} 失敗 ({exc})")

        def run():
            while True:
                try:
                    registration = db.reference(path).listen(safe_handler)
                    registration._thread.join()
                    self.log(f"LINK: {path} 監聽中斷，重新連線")
                except Exception as exc:
                    self.log(f"LINK: {path} 監聽失敗，重試中 ({exc})")
                time.sleep(1)

        threading.Thread(target=run, daemon=True).start()

    def _on_estop(self, cmd):
        if self.motion.handle_estop(cmd):
            self.publish_state()  # 立刻回報，不等下一次心跳

    def _on_action(self, cmd):
        if cmd is None:
            return
        accepted, reason = self.gate.check(cmd, self.server_now_ms())
        if not accepted:
            self.log(f"WEB-CMD: 拒收指令（{reason}）")
            return
        try:
            if self.execute(cmd["action"], cmd.get("dist")) is not False:
                self.log(f"WEB-CMD: 執行 {cmd['action']}")
        except Halted:
            self.log("WEB-CMD: 急停鎖定中，拒絕執行")

    # ---- 狀態回報 ----
    def publish_state(self):
        self._bridge.child("robot_state").set({
            "heartbeat": SERVER_TIMESTAMP,
            "estop_latched": self.motion.halted,
            "estop_ack_id": self.motion.ack_id,
            "auto_running": self.motion.is_running("AUTO"),
            "work_running": self.motion.is_running("WORK"),
            "simulated": self.simulated,
        })

    def _heartbeat(self):
        last_sync = time.monotonic()
        while True:
            try:
                self.publish_state()
                if time.monotonic() - last_sync > RESYNC_S:
                    self._sync_clock()
                    last_sync = time.monotonic()
            except Exception as exc:
                self.log(f"LINK: 狀態回報失敗 ({exc})")
            time.sleep(HEARTBEAT_S)
