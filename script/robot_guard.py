"""機器人端的安全邏輯：指令檢查、急停鎖定、斷線自動停止、移動上限。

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
MOVE_SIGNAL = "Cmd_Move"

# 鎖定的原因，會顯示在網頁上
HALT_REASONS = {
    "ESTOP": "有人按下急停",
    "LINK_LOST": "收不到操作端的心跳",
    "MOVE_LIMIT": "累積移動距離達到上限",
}
WATCH_INTERVAL_S = 0.1

# 設定值的（預設, 下限, 上限）。預設刻意保守，待實機確認
LIMITS = {
    "MAX_MOVE_CM": (30, 1, 100),
    "OPERATOR_TIMEOUT_S": (3, 1, 10),
    "MAX_TRAVEL_CM": (100, 1, 1000),
}


def load_limits(env):
    """讀取安全上限。填錯時丟出 ValueError，不能帶著無效的上限啟動。"""
    values = {}
    for name, (default, low, high) in LIMITS.items():
        raw = env.get(name) or default
        try:
            value = float(raw)
        except ValueError:
            value = math.nan
        if not low <= value <= high:
            raise ValueError(f"{name} 必須是 {low} 到 {high} 之間的數字")
        values[name.lower()] = value
    return values


class Halted(Exception):
    """已鎖定，動作程序必須立刻結束。"""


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
    """所有動作訊號的唯一出口。鎖定後任何動作訊號都送不出去，只能在現場解除。

    三種情況會鎖定：按下急停、AUTO／WORK 執行中收不到操作端心跳、累積移動距離達到上限。
    """

    def __init__(self, board, log=lambda msg: None, pulse_s=0.2,
                 operator_timeout_s=LIMITS["OPERATOR_TIMEOUT_S"][0],
                 max_travel_cm=LIMITS["MAX_TRAVEL_CM"][0], latch_path=None):
        self._board = board
        self._log = log
        self._pulse_s = pulse_s
        self._operator_timeout_s = operator_timeout_s
        self._latch_path = latch_path  # 斷網時寫不進資料庫，所以鎖定狀態也要留在本機
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._running = set()
        self._operator_ts = 0
        self._operator_at = -math.inf
        self._last_target_cm = 0.0
        self.max_travel_cm = max_travel_cm
        self.travel_cm = 0.0
        self.halt_reason = None
        self.ack_id = None  # 最近一次已處理的急停編號
        if latch_path and latch_path.exists():
            self.halt(reason=latch_path.read_text(encoding="utf-8").strip())
            self._log("E-STOP: 上次關閉前為鎖定狀態，維持鎖定")

    # ---- 急停 ----
    @property
    def halted(self):
        return self._stop.is_set()

    def halt(self, estop_id=None, reason="ESTOP"):
        """鎖定。訊號會維持到有人在現場解除，不會自動恢復。"""
        with self._lock:
            self._halt_locked(reason)
            if estop_id:
                self.ack_id = estop_id

    def _halt_locked(self, reason):
        first = not self._stop.is_set()
        if first:  # 已經鎖定時保留最初的原因
            self.halt_reason = reason if reason in HALT_REASONS else "ESTOP"
        self._stop.set()
        # 先送急停，再清動作訊號
        self._board.putBoolean(ESTOP_SIGNAL, True)
        for name in MOTION_SIGNALS:
            self._board.putBoolean(name, False)
        if self._latch_path:
            try:
                self._latch_path.write_text(self.halt_reason, encoding="utf-8")
            except OSError as exc:
                self._log(f"E-STOP: 無法把鎖定狀態存到本機 ({exc})")
        if first:
            self._log(f"E-STOP: 已鎖定（{HALT_REASONS[self.halt_reason]}），需在現場解除")

    def handle_estop(self, cmd):
        """處理遠端急停。同一筆只處理一次；不檢查是否過期，寧可多停一次。"""
        estop_id = cmd.get("id") if isinstance(cmd, dict) else None
        if not isinstance(estop_id, str) or not estop_id or estop_id == self.ack_id:
            return False
        self.halt(estop_id)
        return True

    def release(self):
        """解除鎖定並重新累計移動距離，只給現場操作介面呼叫。程序還沒完全結束前不能解除。"""
        with self._lock:
            if self._running:
                self._log("E-STOP: 自動程序尚未結束，請稍後再解除")
                return False
            if self._latch_path:
                try:
                    self._latch_path.unlink(missing_ok=True)
                except OSError as exc:
                    self._log(f"E-STOP: 無法清除本機的鎖定紀錄，維持鎖定 ({exc})")
                    return False
            self._board.putBoolean(ESTOP_SIGNAL, False)
            self.travel_cm = 0.0
            self.halt_reason = None
            self._stop.clear()
        self._log("E-STOP: 已在現場解除")
        return True

    # ---- 操作端心跳 ----
    def operator_seen(self, sent_ms, now_ms):
        """收到操作端心跳。sent_ms 與 now_ms 都是伺服器時間；重連後收到的舊心跳不算數。"""
        if not _is_number(sent_ms) or now_ms is None or sent_ms <= self._operator_ts:
            return False
        age_ms = now_ms - sent_ms
        if age_ms > self._operator_timeout_s * 1000 or age_ms < -FUTURE_TOLERANCE_MS:
            return False
        self._operator_ts = sent_ms
        self._operator_at = time.monotonic() - max(0, age_ms) / 1000  # 從送出的時間開始算
        return True

    @property
    def operator_alive(self):
        return time.monotonic() - self._operator_at <= self._operator_timeout_s

    def _watch(self, name):
        """程序執行期間持續檢查心跳。斷網時不會有任何事件通知，只能靠計時發現。"""
        while True:
            with self._lock:
                if name not in self._running or self._stop.is_set():
                    return
                if not self.operator_alive:
                    self._halt_locked("LINK_LOST")
                    return
            time.sleep(WATCH_INTERVAL_S)

    # ---- 動作訊號 ----
    def fire(self, signal, pulse=True, **settings):
        """先寫入設定值，再觸發動作。鎖定時，或移動會超過累積上限時，丟出 Halted。"""
        with self._lock:
            if self._stop.is_set():
                raise Halted()
            if signal == MOVE_SIGNAL:
                self._count_travel(float(settings["Set_MoveDist"]))
            for name, value in settings.items():
                if isinstance(value, bool):
                    self._board.putBoolean(name, value)
                else:
                    self._board.putNumber(name, float(value))
            self._board.putBoolean(signal, True)
        if pulse:
            threading.Thread(target=self._reset, args=(signal,), daemon=True).start()

    def _count_travel(self, target_cm):
        """累計移動距離，會超過上限就鎖定，不送出這次移動。

        還不確定控制器把 Set_MoveDist 當成「移動多少」還是「移到哪個座標」，
        所以取兩種算法中較大的，寧可提早停。待實機確認。
        """
        step = max(abs(target_cm), abs(target_cm - self._last_target_cm))
        if not self.travel_cm + step <= self.max_travel_cm:  # 這樣寫連 NaN 也會被擋下
            self._halt_locked("MOVE_LIMIT")
            raise Halted()
        self.travel_cm += step
        self._last_target_cm = target_cm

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
        """在背景執行一段程序。已在執行、鎖定中或沒有操作員連線時不啟動。"""
        with self._lock:
            if self._stop.is_set():
                self._log(f"{name}: 鎖定中，拒絕啟動")
                return False
            if not self.operator_alive:
                self._log(f"{name}: 沒有操作員開著遠端操作頁，拒絕啟動")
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
                self._log(f"{name}: 因鎖定而中止")
            except Exception as exc:  # 程序出錯時不能留下「執行中」的假狀態
                self._log(f"{name}: 發生錯誤而中止 ({exc})")
            finally:
                with self._lock:
                    self._running.discard(name)

        threading.Thread(target=self._watch, args=(name,), daemon=True).start()
        threading.Thread(target=runner, daemon=True).start()
        return True


def _is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
