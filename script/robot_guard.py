"""機器人端的安全邏輯：指令檢查、急停鎖定、可中斷的動作程序。

這個檔案刻意不依賴任何硬體或 Firebase 套件，才能在沒有機器人的電腦上測試。
注意：這裡的急停是軟體急停，經由網路與程式傳遞，不能取代機器人上的實體急停裝置。
"""
import collections
import math
import threading
import time

COMMAND_TTL_MS = 5000       # 指令超過 5 秒就拒收
FUTURE_TOLERANCE_MS = 2000  # 容許的時鐘誤差

ACTIONS = {
    "MOVE", "GRAB", "RELEASE", "DETECT", "STANDBY", "TAKE",
    "ROTATE_FRONT", "ROTATE_BACK", "AUTO", "WORK",
}

# 急停時要全部歸零的動作訊號
MOTION_SIGNALS = (
    "Cmd_Move", "Cmd_Gripper", "Cmd_Take", "Cmd_Rotate",
    "Cmd_StandbyRotate", "Cmd_DetectObject",
)
ESTOP_SIGNAL = "Cmd_EmergencyStop"


class Halted(Exception):
    """急停已鎖定，動作程序必須立刻結束。"""


class CommandGate:
    """決定一筆遠端指令能不能執行。時間一律用 Firebase 伺服器時間（毫秒）。"""

    def __init__(self, max_move_cm, ttl_ms=COMMAND_TTL_MS):
        self.max_move_cm = float(max_move_cm)
        self.ttl_ms = ttl_ms
        self._boot_ms = None
        self._seen = collections.deque(maxlen=200)

    def start(self, server_now_ms):
        """記下啟動時間。啟動前發出的指令一律不執行。"""
        self._boot_ms = server_now_ms

    def check(self, cmd, server_now_ms):
        """回傳 (是否接受, 原因)。"""
        if self._boot_ms is None or server_now_ms is None:
            return False, "尚未與伺服器對時"
        if not isinstance(cmd, dict):
            return False, "格式錯誤"

        cmd_id, action, ts = cmd.get("id"), cmd.get("action"), cmd.get("ts")
        if not isinstance(cmd_id, str) or not cmd_id:
            return False, "缺少指令編號"
        if action not in ACTIONS:
            return False, "未知的動作"
        if not _is_number(ts):
            return False, "缺少時間戳"
        if cmd_id in self._seen:
            return False, "重複的指令"
        if ts < self._boot_ms:
            return False, "程式啟動前的舊指令"
        if server_now_ms - ts > self.ttl_ms:
            return False, "指令已過期"
        if ts - server_now_ms > FUTURE_TOLERANCE_MS:
            return False, "時間戳在未來"
        if action == "MOVE":
            dist = cmd.get("dist")
            if not _is_number(dist):
                return False, "移動距離不是數字"
            if abs(dist) > self.max_move_cm:
                return False, f"移動距離超過上限 {self.max_move_cm:g} cm"

        self._seen.append(cmd_id)
        return True, "OK"


class MotionController:
    """所有動作訊號的唯一出口。急停鎖定後，任何動作訊號都送不出去。"""

    def __init__(self, board, log=lambda msg: None, pulse_s=0.2):
        self._board = board
        self._log = log
        self._pulse_s = pulse_s
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._running = set()
        self.ack_id = None  # 最近一次已處理的急停編號

    # ---- 急停 ----
    @property
    def halted(self):
        return self._stop.is_set()

    def halt(self, estop_id=None):
        """鎖定急停。訊號會維持到有人在現場解除，不會自動恢復。"""
        with self._lock:
            self._stop.set()
            # 先送急停，再清動作訊號
            self._board.putBoolean(ESTOP_SIGNAL, True)
            for name in MOTION_SIGNALS:
                self._board.putBoolean(name, False)
            if estop_id:
                self.ack_id = estop_id
        self._log("E-STOP: 急停已鎖定，需在現場解除")

    def handle_estop(self, cmd):
        """處理遠端急停。同一筆只處理一次；不檢查是否過期，寧可多停一次。"""
        estop_id = cmd.get("id") if isinstance(cmd, dict) else None
        if not isinstance(estop_id, str) or not estop_id or estop_id == self.ack_id:
            return False
        self.halt(estop_id)
        return True

    def release(self):
        """解除急停，只給現場操作介面呼叫。程序還沒完全結束前不能解除。"""
        with self._lock:
            if self._running:
                self._log("E-STOP: 自動程序尚未結束，請稍後再解除")
                return False
            self._board.putBoolean(ESTOP_SIGNAL, False)
            self._stop.clear()
        self._log("E-STOP: 已在現場解除")
        return True

    # ---- 動作訊號 ----
    def fire(self, signal, pulse=True, **settings):
        """先寫入設定值，再觸發動作。急停鎖定時丟出 Halted。"""
        with self._lock:
            if self._stop.is_set():
                raise Halted()
            for name, value in settings.items():
                if isinstance(value, bool):
                    self._board.putBoolean(name, value)
                else:
                    self._board.putNumber(name, float(value))
            self._board.putBoolean(signal, True)
        if pulse:
            threading.Thread(target=self._reset, args=(signal,), daemon=True).start()

    def clear(self, signal):
        self._board.putBoolean(signal, False)

    def _reset(self, signal):
        time.sleep(self._pulse_s)
        self.clear(signal)

    # ---- 自動程序 ----
    def wait(self, seconds):
        """取代 time.sleep：急停時立刻醒來並結束程序。"""
        if self._stop.wait(seconds):
            raise Halted()

    def is_running(self, name):
        return name in self._running

    def run_sequence(self, name, body):
        """在背景執行一段程序。已在執行或急停鎖定時不啟動。"""
        with self._lock:
            if self._stop.is_set():
                self._log(f"{name}: 急停鎖定中，拒絕啟動")
                return False
            if name in self._running:
                self._log(f"{name}: 已經在執行中")
                return False
            self._running.add(name)

        def runner():
            try:
                body()
                self._log(f"{name}: 執行完畢")
            except Halted:
                self._log(f"{name}: 因急停而中止")
            except Exception as exc:  # 程序出錯時不能留下「執行中」的假狀態
                self._log(f"{name}: 發生錯誤而中止 ({exc})")
            finally:
                with self._lock:
                    self._running.discard(name)

        threading.Thread(target=runner, daemon=True).start()
        return True


def _is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
