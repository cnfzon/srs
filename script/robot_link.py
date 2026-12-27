"""機器人端與 Firebase Realtime Database 的連線：對時、收指令與心跳、回報狀態。

receive_data.py（真機）和 simulate_robot.py（模擬）共用這個檔案。
"""
import functools
import threading
import time

from firebase_admin import db

from robot_guard import CommandGate, Halted

SERVER_TIMESTAMP = {".sv": "timestamp"}
HEARTBEAT_S = 1.0
RESYNC_S = 60.0
HTTP_TIMEOUT_S = 5
# firebase_admin 的監聽沒有讀取逾時：網路默默斷掉時會永遠卡住，不會報錯也不會重連。
# 伺服器約每 30 秒會送 keep-alive，超過這個時間完全沒有資料就重新連線
LISTEN_TIMEOUT_S = 45


class RobotLink:
    def __init__(self, motion, gate: CommandGate, execute, log=lambda msg: None, simulated=False,
                 listen_timeout_s=LISTEN_TIMEOUT_S):
        self.motion = motion
        self.gate = gate
        self.execute = execute  # execute(action, dist)
        self.log = log
        self.simulated = simulated
        self._listen_timeout_s = listen_timeout_s
        self._offset_ms = None
        self._bridge = db.reference("command_bridge")

    def server_now_ms(self):
        if self._offset_ms is None:
            return None
        return int(time.monotonic() * 1000) + self._offset_ms  # 不受系統時鐘被調整影響

    def start(self):
        """對時失敗會丟出例外：對不到時間就不應該開始接收指令。"""
        self._sync_clock()
        self._restore_estop()
        self.gate.start(self.server_now_ms())
        # 急停與一般指令分開監聽，急停不會被後來的指令蓋掉
        self.listen_forever("command_bridge/estop_cmd", self._on_estop)
        self.listen_forever("command_bridge/action_cmd", self._on_action)
        self.listen_forever("command_bridge/operator_heartbeat", self._on_operator)
        threading.Thread(target=self._heartbeat, daemon=True).start()

    # ---- 對時 ----
    def _sync_clock(self):
        ref = self._bridge.child("robot_clock")
        before = time.monotonic() * 1000
        ref.set(SERVER_TIMESTAMP)
        after = time.monotonic() * 1000
        self._offset_ms = int(ref.get() - (before + after) / 2)

    # ---- 急停狀態跨重啟保留 ----
    def _restore_estop(self):
        state = self._bridge.child("robot_state").get() or {}
        self.motion.ack_id = state.get("estop_ack_id")
        if state.get("estop_latched"):
            self.motion.halt(self.motion.ack_id, reason=state.get("halt_reason"))
            self.log("E-STOP: 上次關閉前為鎖定狀態，維持鎖定")

    # ---- 監聽 ----
    def listen_forever(self, path, handler):
        """firebase_admin 的監聽執行緒遇到斷網會直接結束或永遠卡住，所以要自己設逾時並重新監聽。"""
        def safe_handler(event):
            try:
                handler(event.data)
            except Exception as exc:
                self.log(f"LINK: 處理 {path} 失敗 ({exc})")

        def run():
            while True:
                try:
                    ref = db.reference(path)
                    session = ref._client.create_listener_session()
                    session.request = functools.partial(
                        session.request, timeout=(HTTP_TIMEOUT_S, self._listen_timeout_s))
                    registration = ref._listen_with_session(safe_handler, session)
                    registration._thread.join()
                    self.log(f"LINK: {path} 監聽中斷，重新連線")
                except Exception as exc:
                    self.log(f"LINK: {path} 監聽失敗，重試中 ({exc})")
                time.sleep(1)

        threading.Thread(target=run, daemon=True).start()

    def _on_estop(self, cmd):
        if self.motion.handle_estop(cmd):
            self.publish_state()  # 立刻回報，不等下一次心跳

    def _on_operator(self, beat):
        if isinstance(beat, dict):
            self.motion.operator_seen(beat.get("ts"), self.server_now_ms())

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
            self.log("WEB-CMD: 鎖定中，拒絕執行")

    # ---- 狀態回報 ----
    def publish_state(self):
        self._bridge.child("robot_state").set({
            "heartbeat": SERVER_TIMESTAMP,
            "estop_latched": self.motion.halted,
            "estop_ack_id": self.motion.ack_id,
            "halt_reason": self.motion.halt_reason,
            "travel_cm": round(self.motion.travel_cm, 1),
            "max_travel_cm": self.motion.max_travel_cm,
            "auto_running": self.motion.is_running("AUTO"),
            "work_running": self.motion.is_running("WORK"),
            "simulated": self.simulated,
        })

    def _heartbeat(self):
        last_sync = time.monotonic()
        while True:
            try:
                self.publish_state()
                # 監聽卡住時急停仍要有效，所以另外主動查一次。同一筆急停只會處理一次
                self._on_estop(self._bridge.child("estop_cmd").get())
                if time.monotonic() - last_sync > RESYNC_S:
                    self._sync_clock()
                    last_sync = time.monotonic()
            except Exception as exc:
                self.log(f"LINK: 狀態回報失敗 ({exc})")
            time.sleep(HEARTBEAT_S)
