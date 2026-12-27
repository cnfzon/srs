"""模擬機器人：沒有硬體時用來展示遠端操作頁，只能連 Firebase Emulator。

指令檢查、急停與狀態回報和真機用同一份程式（robot_guard.py、robot_link.py），
但不會連到任何控制器。網頁會依 simulated 欄位標示「模擬」。

用法：先啟動 `pnpm emulators`，再執行 `python script/simulate_robot.py`
"""
import base64
import json
import math
import os
import time

os.environ.setdefault("FIREBASE_DATABASE_EMULATOR_HOST", "127.0.0.1:9000")
if not os.environ["FIREBASE_DATABASE_EMULATOR_HOST"].startswith(("127.0.0.1:", "localhost:")):
    raise SystemExit("模擬器只能連本機的 Firebase Emulator")

import firebase_admin
from firebase_admin import db

from robot_guard import CommandGate, MotionController, load_limits
from robot_link import HTTP_TIMEOUT_S, RobotLink

DATABASE_URL = "https://demo-srs-default-rtdb.firebaseio.com"
SIGNALS = {
    "GRAB": "Cmd_Gripper", "RELEASE": "Cmd_Gripper", "DETECT": "Cmd_DetectObject",
    "STANDBY": "Cmd_StandbyRotate", "TAKE": "Cmd_Take",
    "ROTATE_FRONT": "Cmd_Rotate", "ROTATE_BACK": "Cmd_Rotate",
}


class PrintBoard:
    """取代真正的控制器，只把訊號印出來。"""

    def putBoolean(self, name, value):
        if value:
            print(f"  [模擬訊號] {name} = {value}")

    def putNumber(self, name, value):
        print(f"  [模擬訊號] {name} = {value}")


def main():
    log = lambda msg: print(time.strftime("[%H:%M:%S]"), msg)
    firebase_admin.initialize_app(options={"databaseURL": DATABASE_URL, "httpTimeout": HTTP_TIMEOUT_S})
    limits = load_limits(os.environ)
    motion = MotionController(
        PrintBoard(), log=log, operator_timeout_s=limits["operator_timeout_s"], max_travel_cm=limits["max_travel_cm"])

    def auto():
        for signal in ("Cmd_DetectObject", "Cmd_Take", "Cmd_Gripper", "Cmd_Rotate"):
            motion.fire(signal)
            motion.wait(1)
        motion.fire("Cmd_Move", Set_MoveDist=8)
        motion.wait(1)

    def work():
        while True:
            auto()

    def execute(action, dist):
        if action == "MOVE":
            motion.fire("Cmd_Move", Set_MoveDist=dist)
        elif action == "AUTO":
            return motion.run_sequence("AUTO", auto)
        elif action == "WORK":
            return motion.run_sequence("WORK", work)
        else:
            motion.fire(SIGNALS[action])

    bridge = db.reference("command_bridge")

    def handshake(data):
        if isinstance(data, dict) and data.get("cmd") == "B" and data.get("src") == "web":
            bridge.update({"cmd": "C", "src": "local"})

    link = RobotLink(motion, CommandGate(limits["max_move_cm"]), execute, log=log, simulated=True)
    link.start()
    link.listen_forever("command_bridge", handshake)
    bridge.update({"cmd": "A", "src": "local"})
    log("模擬機器人已啟動（沒有連接任何硬體）。輸入 r 再按 Enter 可解除急停，Ctrl+C 結束。")

    import threading

    def telemetry():
        while True:
            t = time.time()
            sample = {
                "camera_coordinates": {"x": 320.0, "y": 240.0},
                "target_coordinates": {"x": round(320 + 120 * math.sin(t / 3)), "y": 240, "z": 500},
                "target_confidence": 0.0, "total_quantity": 1, "status": "simulated",
            }
            try:
                bridge.update({"payload": base64.b64encode(json.dumps(sample).encode()).decode()})
            except Exception as exc:
                log(f"遙測上傳失敗 ({exc})")
            time.sleep(1)

    threading.Thread(target=telemetry, daemon=True).start()
    while True:
        try:
            if input().strip().lower() == "r":
                motion.release()
        except EOFError:  # 沒有鍵盤輸入時（例如在背景執行）就持續運作
            time.sleep(3600)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\n模擬結束")
