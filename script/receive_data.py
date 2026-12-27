import pygame
import sys
import datetime
import math
import time
import numpy as np
import cv2
import threading
import asyncio
import av
import json
import base64
import os
import pathlib

# 硬體與神經網路模組
from ultralytics import YOLO
from openni import openni2
from openni import _openni2 as c_api
from networktables import NetworkTables

# 網路與遠端連線模組
import firebase_admin
from dotenv import load_dotenv
from firebase_admin import credentials, db
from aiortc import RTCPeerConnection, RTCSessionDescription, VideoStreamTrack, RTCConfiguration, RTCIceServer

from robot_guard import CommandGate, Halted, MotionController, load_limits
from robot_link import HTTP_TIMEOUT_S, RobotLink

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
load_dotenv(SCRIPT_DIR / ".env")


def require_env(name):
    """讀取必填的環境變數。欄位說明見 script/.env.example。"""
    value = os.environ.get(name)
    if not value:
        sys.exit(f"缺少環境變數 {name}，請參考 script/.env.example")
    return value

# ==========================================
# 0. 全域日誌與狀態系統
# ==========================================
logs = [f"[{datetime.datetime.now().strftime('%H:%M:%S')}] SYSTEM BOOT COMPLETE..."]

def log_msg(msg):
    time_str = datetime.datetime.now().strftime('%H:%M:%S')
    logs.append(f"[{time_str}] {msg}")
    if len(logs) > 5: logs.pop(0)

global_detected_count = 0
global_target_cx = 320
global_target_cy = 240
global_robot_pos = 0.0  

# ==========================================
# 1. 初始化 NetworkTables
# ==========================================
ROBOT_IP = require_env("ROBOT_IP")
print(f"正在嘗試連線到 VMX-pi ({ROBOT_IP})...")
NetworkTables.initialize(server=ROBOT_IP)
sd = NetworkTables.getTable("SmartDashboard")

try:
    limits = load_limits(os.environ)
except ValueError as e:
    sys.exit(f"script/.env 設定錯誤：{e}")

# 所有動作訊號都經過 motion，鎖定後就送不出去
motion = MotionController(
    sd, log=log_msg, operator_timeout_s=limits["operator_timeout_s"],
    max_travel_cm=limits["max_travel_cm"], latch_path=SCRIPT_DIR / ".estop-latch",
)

# ==========================================
# 2. 初始化 Firebase 與 WebRTC
# ==========================================
FIREBASE_CRED_PATH = require_env("FIREBASE_CRED_PATH")
FIREBASE_DB_URL = require_env("FIREBASE_DATABASE_URL")

print("初始化 Firebase...")
try:
    cred = credentials.Certificate(FIREBASE_CRED_PATH)
    firebase_admin.initialize_app(cred, {'databaseURL': FIREBASE_DB_URL, 'httpTimeout': HTTP_TIMEOUT_S})
    webrtc_ref = db.reference('webrtc_signaling')
    command_bridge_ref = db.reference('command_bridge')
    print("✅ Firebase 初始化成功！")
except Exception as e:
    print(f"❌ Firebase 初始化失敗: {e}")
    sys.exit()

# 1. 交握：網頁端（操作員）回應 B 後，回傳 C 表示雙向都通
def handle_handshake(data):
    if isinstance(data, dict) and data.get('cmd') == 'B' and data.get('src') == 'web':
        command_bridge_ref.update({'cmd': 'C', 'src': 'local'})
        log_msg("WEB: Handshake Confirmed (Link Live)")

# 2. 遠端指令：檢查與監聽在 robot_link.py，這裡只負責對應到動作
def execute_remote(action, dist):
    if action == 'MOVE': motion.fire("Cmd_Move", Set_MoveDist=dist, Set_MoveState=True)
    elif action == 'GRAB': motion.fire("Cmd_Gripper", Set_GripperState=True)
    elif action == 'RELEASE': motion.fire("Cmd_Gripper", Set_GripperState=False)
    elif action == 'DETECT': motion.fire("Cmd_DetectObject")
    elif action == 'STANDBY': motion.fire("Cmd_StandbyRotate")
    elif action == 'TAKE': motion.fire("Cmd_Take")
    elif action == 'ROTATE_FRONT': motion.fire("Cmd_Rotate", Set_RotateDir=False)
    elif action == 'ROTATE_BACK': motion.fire("Cmd_Rotate", Set_RotateDir=True)
    elif action == 'AUTO': return cmd_auto()
    elif action == 'WORK': return cmd_work()

# ==========================================
# --- WebRTC 影像串流設定 ---
# ==========================================
class YOLOVideoTrack(VideoStreamTrack):
    def __init__(self):
        super().__init__()
        self.current_frame = None

    def update_frame(self, frame):
        self.current_frame = frame

    async def recv(self):
        img = self.current_frame if self.current_frame is not None else np.zeros((480, 640, 3), dtype=np.uint8)
        frame = av.VideoFrame.from_ndarray(img, format="bgr24")
        pts, time_base = await self.next_timestamp()
        frame.pts = pts
        frame.time_base = time_base
        return frame

video_track = YOLOVideoTrack()

# 沒有設定 TURN 時只用 STUN，部分網路環境可能連不上影像
TURN_USERNAME = os.environ.get("TURN_USERNAME")
TURN_CREDENTIAL = os.environ.get("TURN_CREDENTIAL")

async def process_offer(offer_dict, loop):
    print("📥 正在處理新的 Offer...")
    ice_servers = [RTCIceServer(urls=["stun:stun.relay.metered.ca:80"])]
    if TURN_USERNAME and TURN_CREDENTIAL:
        ice_servers.append(RTCIceServer(
            urls=[
                "turn:global.relay.metered.ca:80",
                "turn:global.relay.metered.ca:80?transport=tcp",
                "turn:global.relay.metered.ca:443",
                "turns:global.relay.metered.ca:443?transport=tcp"
            ],
            username=TURN_USERNAME,
            credential=TURN_CREDENTIAL
        ))

    config = RTCConfiguration(iceServers=ice_servers)
    new_pc = RTCPeerConnection(configuration=config)
    new_pc.addTrack(video_track)

    @new_pc.on("connectionstatechange")
    async def on_connectionstatechange():
        print(f"📡 WebRTC 連線狀態: {new_pc.connectionState}")
        if new_pc.connectionState in ["failed", "closed"]:
            await new_pc.close()

    try:
        offer = RTCSessionDescription(sdp=offer_dict['sdp'], type=offer_dict['type'])
        await new_pc.setRemoteDescription(offer)
        answer = await new_pc.createAnswer()
        await new_pc.setLocalDescription(answer)

        while new_pc.iceGatheringState != "complete":
            await asyncio.sleep(0.1)

        webrtc_ref.child('answer').set({
            'sdp': new_pc.localDescription.sdp,
            'type': new_pc.localDescription.type
        })
        print(f"✅ WebRTC 握手完成，已回傳 Answer")
    except Exception as e:
        print(f"❌ 建立連線錯誤: {e}")
        await new_pc.close()

async def run_webrtc_signaling(loop):
    print("📡 信令系統啟動...")
    webrtc_ref.child('offer').delete()
    webrtc_ref.child('answer').delete()

    def handle_offer(event):
        if event.data and isinstance(event.data, dict):
            if 'sdp' in event.data and event.data.get('type') == 'offer':
                asyncio.run_coroutine_threadsafe(process_offer(event.data, loop), loop)

    webrtc_ref.child('offer').listen(handle_offer)
    while True:
        await asyncio.sleep(1)

loop = asyncio.new_event_loop()
def start_async_loop(loop):
    asyncio.set_event_loop(loop)
    loop.run_until_complete(run_webrtc_signaling(loop))

threading.Thread(target=start_async_loop, args=(loop,), daemon=True).start()

# ==========================================
# 3. 初始化 YOLO 模型與 OpenNI2 深度鏡頭
# ==========================================
print("載入 YOLOv11 模型中...")
model = YOLO(require_env("YOLO_WEIGHTS_PATH"))
model.to("cuda")

dll_path = require_env("OPENNI2_PATH")
print("載入 OpenNI2 引擎...")
openni2.initialize(dll_path)

try:
    dev = openni2.Device.open_any()
    print("✅ 成功連接 3D 相機深度模組！")
    depth_stream = dev.create_depth_stream()
    depth_stream.set_video_mode(c_api.OniVideoMode(pixelFormat=c_api.OniPixelFormat.ONI_PIXEL_FORMAT_DEPTH_1_MM, resolutionX=640, resolutionY=480, fps=30))
    depth_stream.start()
except Exception as e:
    print(f"❌ 找不到深度相機，錯誤: {e}")
    openni2.unload()
    sys.exit()

# ==========================================
# 4. 定義多執行緒相機
# ==========================================
class ThreadedCamera:
    def __init__(self, src=0):
        self.cap = cv2.VideoCapture(src, cv2.CAP_DSHOW)
        fourcc = cv2.VideoWriter_fourcc(*'MJPG')
        self.cap.set(cv2.CAP_PROP_FOURCC, fourcc)
        self.cap.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
        self.cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)
        self.cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        self.ret, self.frame = self.cap.read()
        self.stopped = False
        self.thread = threading.Thread(target=self.update, args=())
        self.thread.daemon = True
        self.thread.start()

    def update(self):
        while not self.stopped:
            if self.cap.isOpened():
                self.ret, self.frame = self.cap.read()

    def read(self):
        return self.ret, self.frame

    def stop(self):
        self.stopped = True
        self.thread.join()
        self.cap.release()

cam = ThreadedCamera(src=0)

# ==========================================
# 5. 初始化 Pygame 與介面設定
# ==========================================
pygame.init()
WIDTH, HEIGHT = 840, 660
screen = pygame.display.set_mode((WIDTH, HEIGHT))
pygame.display.set_caption("機器視覺與 VMX-pi 控制介面")

WHITE, BLACK, GRAY, DARK_GRAY = (250, 250, 250), (20, 20, 20), (180, 180, 180), (100, 100, 100)
LIGHT_GRAY, RED, GREEN = (220, 220, 220), (220, 50, 50), (50, 200, 50)
BLUE, LIGHT_BLUE, BG_DARK = (50, 150, 255), (150, 200, 255), (30, 30, 30)
ORANGE = (255, 165, 0)

def get_retro_font(size, bold=False):
    return pygame.font.SysFont(["microsoftjhenghei", "mingliu", "simhei", "couriernew"], size, bold=bold)

font_sm = get_retro_font(14)
font_md = get_retro_font(18, True)
font_lg = get_retro_font(24, True)

def draw_text(surface, text, font, color, x, y):
    img = font.render(str(text), True, color)
    surface.blit(img, (x, y))

def draw_rect_radius(surface, color, rect, radius, border=0, border_color=GRAY):
    pygame.draw.rect(surface, color, rect, 0, radius)
    if border > 0:
        pygame.draw.rect(surface, border_color, rect, border, radius)

def cvimage_to_pygame(cv_image, width, height):
    img = cv2.resize(cv_image, (width, height))
    img = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
    img = np.swapaxes(img, 0, 1)
    return pygame.surfarray.make_surface(img)

# ⭐ 修改：放開滑鼠才觸發的按鈕
class SimpleButton:
    def __init__(self, rect, text, action_func, bg_color=LIGHT_BLUE):
        self.rect = pygame.Rect(rect)
        self.text = text
        self.action_func = action_func
        self.bg_color = bg_color
        self.is_hovered = False
        self.is_pressed = False

    def handle_event(self, event):
        if event.type == pygame.MOUSEMOTION:
            self.is_hovered = self.rect.collidepoint(event.pos)
        elif event.type == pygame.MOUSEBUTTONDOWN and event.button == 1:
            if self.is_hovered:
                self.is_pressed = True
        elif event.type == pygame.MOUSEBUTTONUP and event.button == 1:
            # 確保是在按鈕範圍內「按下並放開」才觸發
            if self.is_pressed and self.is_hovered:
                self.action_func() 
            self.is_pressed = False

    def draw(self, surface):
        color = BLUE if self.is_pressed else (self.bg_color if not self.is_hovered else WHITE)
        draw_rect_radius(surface, color, self.rect, 5, 2, DARK_GRAY)
        text_img = font_md.render(self.text, True, BLACK)
        surface.blit(text_img, (self.rect.centerx - text_img.get_width()//2, self.rect.centery - text_img.get_height()//2))

class ToggleButton:
    def __init__(self, rect, text_false, text_true):
        self.rect = pygame.Rect(rect)
        self.text_false = text_false
        self.text_true = text_true
        self.state = False
        self.is_hovered = False

    def handle_event(self, event):
        if event.type == pygame.MOUSEMOTION:
            self.is_hovered = self.rect.collidepoint(event.pos)
        elif event.type == pygame.MOUSEBUTTONDOWN and event.button == 1:
            if self.is_hovered:
                self.state = not self.state

    def draw(self, surface):
        color = GREEN if self.state else GRAY
        if self.is_hovered: color = tuple(min(255, c + 30) for c in color)
        draw_rect_radius(surface, color, self.rect, 5, 2, DARK_GRAY)
        text = self.text_true if self.state else self.text_false
        text_img = font_md.render(text, True, BLACK)
        surface.blit(text_img, (self.rect.centerx - text_img.get_width()//2, self.rect.centery - text_img.get_height()//2))

class RoundedInputField:
    def __init__(self, rect, label, start_text=""):
        self.rect = pygame.Rect(rect)
        self.label = label
        self.text = start_text
        self.is_active = False

    def handle_event(self, event):
        if event.type == pygame.MOUSEBUTTONDOWN:
            self.is_active = self.rect.collidepoint(event.pos)
        elif event.type == pygame.KEYDOWN and self.is_active:
            if event.key == pygame.K_BACKSPACE:
                self.text = self.text[:-1]
            elif event.key == pygame.K_RETURN:
                self.is_active = False
            elif event.unicode.isprintable():
                self.text += event.unicode

    def draw(self, surface):
        draw_text(surface, self.label, font_sm, BLACK, self.rect.x, self.rect.y - 18)
        draw_rect_radius(surface, WHITE, self.rect, 5, 2, BLUE if self.is_active else GRAY)
        text_img = font_md.render(self.text, True, BLACK)
        surface.blit(text_img, (self.rect.x + 5, self.rect.y + 4))
        if self.is_active and (pygame.time.get_ticks() % 1000 < 500):
            cursor_x = self.rect.x + 5 + text_img.get_width()
            pygame.draw.line(surface, BLACK, (cursor_x, self.rect.y + 5), (cursor_x, self.rect.y + self.rect.height - 5), 2)

# --- 按鈕事件定義 ---
def local_action(label, signal, **settings):
    """現場按鈕共用：急停鎖定時不送出，只記錄。"""
    try:
        motion.fire(signal, **settings)
        log_msg(f"NT: {label}")
    except Halted:
        log_msg("E-STOP: 鎖定中，請先在現場解除")

def cmd_detect(): local_action("Triggered Detect Object", "Cmd_DetectObject")
def cmd_standby(): local_action("Triggered Standby", "Cmd_StandbyRotate")
def cmd_take(): local_action("Triggered Take", "Cmd_Take")
def cmd_rotate(): local_action(f"Rotate ({'Back' if toggle_rotate.state else 'Front'})", "Cmd_Rotate", Set_RotateDir=toggle_rotate.state)
def cmd_gripper(): local_action(f"Gripper ({'Close' if toggle_gripper.state else 'Open'})", "Cmd_Gripper", Set_GripperState=toggle_gripper.state)

def cmd_move():
    try:
        dist = float(input_move.text)
    except ValueError:
        log_msg("ERROR: Move Dist must be a number!")
        return
    local_action(f"Move (Dist: {dist})", "Cmd_Move", Set_MoveDist=dist, Set_MoveState=True)

# ------------------------------------------
# Auto 與 Work 自動程序
# 規則：等待一律用 motion.wait，動作一律用 motion.fire，急停時兩者都會立刻中止程序
# ------------------------------------------
def move_to(position):
    """移動到指定座標。先放開再觸發，確保控制器看得到訊號變化。"""
    motion.clear("Cmd_Move")
    motion.wait(0.05)
    motion.fire("Cmd_Move", pulse=False, Set_MoveDist=position, Set_MoveState=True)

def pick_and_place():
    """拿取、夾緊、轉到後方放開、再轉回前方。"""
    motion.fire("Cmd_Take"); motion.wait(1)
    motion.fire("Cmd_Gripper", pulse=False, Set_GripperState=True); motion.wait(1)
    motion.fire("Cmd_StandbyRotate"); motion.wait(1)
    motion.fire("Cmd_Rotate", pulse=False, Set_RotateDir=True); motion.wait(3)
    motion.fire("Cmd_Gripper", pulse=False, Set_GripperState=False); motion.wait(1)
    motion.fire("Cmd_Rotate", pulse=False, Set_RotateDir=False); motion.wait(3)

def auto_sequence():
    global global_robot_pos
    log_msg("AUTO: 開始執行自動程序...")
    motion.fire("Cmd_DetectObject"); motion.wait(1)
    pick_and_place()

    global_robot_pos = 8.0
    step_dist = 4.0
    global_robot_pos += step_dist
    move_to(global_robot_pos)
    log_msg(f"NT (Auto): Move X {step_dist}cm (目標座標: {global_robot_pos})")
    motion.wait(2)
    motion.fire("Cmd_DetectObject"); motion.wait(1)

def cmd_auto(): return motion.run_sequence("AUTO", auto_sequence)

def work_sequence():
    global global_robot_pos
    log_msg("WORK: 開始執行全自動連續夾取程序 (三段變速版)...")

    while True:  # 由鎖定中止（急停、斷線、移動上限）：motion.wait 與 motion.fire 會丟出 Halted
        log_msg("WORK: 啟動新一輪辨識任務...")
        motion.fire("Cmd_DetectObject")
        motion.wait(1.0)

        last_cx, last_cy = global_target_cx, global_target_cy
        stable_start_time = time.time()
        STABLE_THRESHOLD = 30
        WAIT_TIME = 2.0

        log_msg("WORK: 等待目標靜止中...")
        while True:
            if global_detected_count == 0:
                stable_start_time = time.time()
                motion.wait(0.5); continue
            dist_moved = math.hypot(global_target_cx - last_cx, global_target_cy - last_cy)
            if dist_moved > STABLE_THRESHOLD:
                stable_start_time = time.time(); last_cx, last_cy = global_target_cx, global_target_cy
                motion.wait(0.1); continue
            if time.time() - stable_start_time >= WAIT_TIME: break
            motion.wait(0.1)

        cam_cx = 320
        error_x = global_target_cx - cam_cx

        if abs(error_x) <= 15:
            log_msg("WORK: ✅ X 軸已精準對齊，準備執行夾取程序！")
        else:
            raw_dist = round(error_x / 16.0, 2)
            abs_dist = abs(raw_dist)
            if abs_dist > 10.0: move_type = "大移動"; step_dist = min(raw_dist, 30.0) if raw_dist > 0 else max(raw_dist, -30.0)
            elif abs_dist > 6.0: move_type = "正常移動"; step_dist = raw_dist
            else: move_type = "小移動"; step_dist = max(2.5, raw_dist) if raw_dist > 0 else min(-2.5, raw_dist)

            global_robot_pos += step_dist
            move_to(global_robot_pos)
            log_msg(f"WORK: [{move_type}] 往{'右' if step_dist > 0 else '左'}移動 {abs(step_dist):.2f} cm")
            motion.wait(3.0)
            continue

        log_msg("WORK: 目標鎖定，啟動拿取物件程序...")
        pick_and_place()
        motion.fire("Cmd_Move", pulse=False, Set_MoveDist=8.0, Set_MoveState=True)
        motion.wait(3)

        log_msg("WORK: 單次夾取任務完成！準備下一次辨識...")
        motion.fire("Cmd_DetectObject"); motion.wait(1.0)

def cmd_work(): return motion.run_sequence("WORK", work_sequence)

# --- 建立 UI 版面與元件 ---
clock = pygame.time.Clock()

rect_A = pygame.Rect(0, 0, 640, 480)
rect_B = pygame.Rect(640, 0, 200, 480)
rect_C = pygame.Rect(0, 480, 840, 60) 
rect_D = pygame.Rect(0, 540, 840, 60)
rect_E = pygame.Rect(0, 600, 840, 60)

btn_detect = SimpleButton((650, 40, 180, 35), "偵測物件 (Detect)", cmd_detect)
btn_standby = SimpleButton((650, 85, 180, 35), "待機模式 (Standby)", cmd_standby)
btn_take = SimpleButton((650, 130, 180, 35), "拿取物件 (Take)", cmd_take)
toggle_rotate = ToggleButton((650, 190, 85, 35), "前 (0)", "後 (1)")
btn_rotate = SimpleButton((745, 190, 85, 35), "執行轉向", cmd_rotate, bg_color=LIGHT_GRAY)
toggle_gripper = ToggleButton((650, 245, 85, 35), "放開 (0)", "夾緊 (1)")
btn_gripper = SimpleButton((745, 245, 85, 35), "執行夾爪", cmd_gripper, bg_color=LIGHT_GRAY)
input_move = RoundedInputField((650, 315, 180, 30), "距離 (Dist) - 正右/負左", "15.0")
btn_move = SimpleButton((650, 355, 180, 35), "執行移動 (Move)", cmd_move, bg_color=LIGHT_GRAY)
btn_auto = SimpleButton((650, 395, 180, 35), "⭐ 執行 Auto ⭐", cmd_auto, bg_color=ORANGE)
btn_work = SimpleButton((650, 435, 180, 35), "🔥 執行 Work 🔥", cmd_work, bg_color=RED)

btn_estop = SimpleButton((10, 608, 560, 44), "緊急停止 (E-STOP)", motion.halt, bg_color=RED)
btn_release = SimpleButton((580, 608, 250, 44), "現場解除急停", motion.release, bg_color=LIGHT_GRAY)

ui_elements = [btn_detect, btn_standby, btn_take, toggle_rotate, btn_rotate, 
               toggle_gripper, btn_gripper, input_move, btn_move, btn_auto, btn_work,
               btn_estop, btn_release]

# 介面建好後才開始接收遠端指令
link = RobotLink(motion, CommandGate(max_move_cm=limits["max_move_cm"]), execute_remote, log=log_msg)
try:
    link.start()
    link.listen_forever("command_bridge", handle_handshake)
except Exception as e:
    print(f"❌ 無法與 Firebase 對時，不啟動遠端控制: {e}")
    sys.exit(1)

sys_status = "IDLE"
sys_coord = "(0, 0, 0)"
sys_count = "00"
sys_conf = "0.00"

# ==========================================
# 上傳 Base64 Sensor Data 
# ==========================================
last_upload_time = 0
UPLOAD_INTERVAL = 1.0  
is_first_payload = True 

def upload_base64_sensor_data(sensor_dict, is_first):
    try:
        base64_payload = base64.b64encode(json.dumps(sensor_dict).encode('utf-8')).decode('utf-8')
        update_data = {
            'ts': int(time.time() * 1000),
            'payload': base64_payload
        }
        if is_first:
            update_data['cmd'] = 'A'
            update_data['src'] = 'local'
        command_bridge_ref.update(update_data)
    except Exception as e:
        pass 

# ==========================================
# 6. 主迴圈
# ==========================================
running = True
while running:
    # A. 事件處理
    for event in pygame.event.get():
        if event.type == pygame.QUIT: running = False
        for element in ui_elements:
            element.handle_event(event)

    screen.fill(WHITE)

    # B. 讀取影像與 YOLO 推論
    ret, color_image = cam.read()
    depth_frame = depth_stream.read_frame()
    
    dist_mm = 0.0  
    best_cx, best_cy = 320, 240
    cam_center_x, cam_center_y = 320, 240
    detected_count = 0
    current_status = sys_status

    if ret and depth_frame.height > 0:
        raw_depth_data = np.ctypeslib.as_array(depth_frame.get_buffer_as_uint16())
        depth_data = raw_depth_data.reshape(depth_frame.height, depth_frame.width)
        
        results = model(color_image, conf=0.8, device='cuda', verbose=False) 
        annotated_frame = results[0].plot()

        detected_count = len(results[0].boxes) if results[0].boxes else 0
        sys_count = f"{detected_count:02d}"
        
        if detected_count > 0:
            closest_dist = float('inf')
            best_box = None
            
            for box in results[0].boxes:
                x1, y1, x2, y2 = map(int, box.xyxy[0])
                cx, cy = (x1 + x2) // 2, (y1 + y2) // 2
                
                dist_to_center_x = abs(cx - cam_center_x)
                if dist_to_center_x < closest_dist:
                    closest_dist = dist_to_center_x
                    best_box = box
                    best_cx, best_cy = cx, cy
            
            global_target_cx = best_cx
            global_target_cy = best_cy
            global_detected_count = detected_count
            
            cls_id = int(best_box.cls[0])
            sys_status = results[0].names[cls_id].upper()
            sys_conf = f"{float(best_box.conf[0]):.2f}"
            current_status = sys_status
            
            depth_h, depth_w = depth_data.shape
            color_h, color_w = color_image.shape[:2]
            mapped_x, mapped_y = int(best_cx * (depth_w / color_w)), int(best_cy * (depth_h / color_h))

            if 0 <= mapped_y < depth_h and 0 <= mapped_x < depth_w:
                dist_mm = float(depth_data[mapped_y, mapped_x])
                sys_coord = f"({best_cx}, {best_cy}, {dist_mm})"
                
                cv2.circle(annotated_frame, (best_cx, best_cy), 5, (0, 0, 255), -1)
                display_text = f"{dist_mm} mm" if dist_mm > 0 else "Too Close!"
                cv2.putText(annotated_frame, display_text, (best_cx + 10, best_cy - 10), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (0, 0, 0), 2)
                cv2.line(annotated_frame, (cam_center_x, cam_center_y), (best_cx, best_cy), (0, 255, 0), 2)

                live_err_x = best_cx - cam_center_x
                live_move_cm = round(live_err_x / 16, 2)
                
                info_text = f"Err X: {live_err_x} px -> Move: {live_move_cm} cm"
                cv2.putText(annotated_frame, info_text, (10, 30), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (255, 0, 255), 2)
                
                mid_x = (cam_center_x + best_cx) // 2
                mid_y = (cam_center_y + best_cy) // 2
                cv2.putText(annotated_frame, f"X:{live_err_x}px", (mid_x, mid_y - 10), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 255, 255), 2)
        else:
            global_detected_count = 0  # 目標消失就歸零，避免 WORK 用舊座標夾取
            sys_status = "DETECTING..."
            current_status = "detecting"
            sys_coord = "(0, 0, 0)"
            sys_conf = "0.00"

        cv2.line(annotated_frame, (0, cam_center_y), (640, cam_center_y), (255, 255, 0), 2)
        cv2.circle(annotated_frame, (cam_center_x, cam_center_y), 5, (0, 0, 255), -1)
        
        # 傳給 WebRTC
        video_track.update_frame(annotated_frame)

        current_time = time.time()
        if current_time - last_upload_time > UPLOAD_INTERVAL:
            sensor_data_dict = {
                "timestamp": datetime.datetime.now().isoformat(),
                "camera_coordinates": {"x": float(cam_center_x), "y": float(cam_center_y)},
                "target_coordinates": {"x": float(best_cx), "y": float(best_cy), "z": float(dist_mm)},
                "target_confidence": float(sys_conf),
                "total_quantity": detected_count,
                "status": "detection" if detected_count > 0 else "idle"
            }
            
            threading.Thread(target=upload_base64_sensor_data, args=(sensor_data_dict, is_first_payload), daemon=True).start()
            
            is_first_payload = False 
            last_upload_time = current_time

        cam_surf = cvimage_to_pygame(annotated_frame, rect_A.width, rect_A.height)
        screen.blit(cam_surf, (0, 0))
    else:
        draw_rect_radius(screen, BG_DARK, rect_A, 0)
        draw_text(screen, "CAMERA SENSOR OFFLINE", font_lg, GRAY, 160, 230)
    
    pygame.draw.rect(screen, GRAY, rect_A, 2)

    # C. 繪製右側控制面板
    pygame.draw.rect(screen, WHITE, rect_B)
    nt_connected = NetworkTables.isConnected()
    conn_color = GREEN if nt_connected else ORANGE
    conn_text = "NT: CONNECTED" if nt_connected else "NT: SEARCHING..."
    draw_text(screen, conn_text, font_md, conn_color, 650, 10)
    pygame.draw.line(screen, GRAY, (650, 33), (830, 33), 2)
    pygame.draw.line(screen, GRAY, (650, 175), (830, 175), 2)

    for element in ui_elements: element.draw(screen)
    pygame.draw.rect(screen, GRAY, rect_B, 2)

    # D. 繪製狀態資訊列
    pygame.draw.rect(screen, WHITE, rect_C)
    draw_text(screen, f"STATUS: {sys_status}", font_md, BLACK, 20, 490)
    draw_text(screen, f"TARGET: {sys_coord}", font_md, BLACK, 250, 490) 
    draw_text(screen, f"COUNT: {sys_count}", font_md, BLACK, 650, 490)
    draw_text(screen, f"CONF:   {sys_conf}", font_md, BLACK, 20, 515)
    
    if global_detected_count > 0:
        current_err_x = global_target_cx - 320
        track_info = f"CAM: (320, 240) | ERR_X: {current_err_x}"
        info_color = GREEN if abs(current_err_x) <= 20 else RED
        draw_text(screen, track_info, font_md, info_color, 250, 515)
    else:
        draw_text(screen, "CAM: (320, 240) | ERR_X: N/A", font_md, GRAY, 250, 515)

    pygame.draw.rect(screen, GRAY, rect_C, 2)

    # E. 繪製即時日誌列
    pygame.draw.rect(screen, WHITE, rect_D)
    if len(logs) > 0:
        draw_text(screen, logs[-2] if len(logs) > 1 else "", font_sm, DARK_GRAY, 10, 550)
        draw_text(screen, logs[-1], font_sm, BLACK, 10, 575)
    pygame.draw.rect(screen, GRAY, rect_D, 2)

    # F. 急停列：鎖定時整列變紅
    pygame.draw.rect(screen, RED if motion.halted else WHITE, rect_E)
    btn_estop.draw(screen)
    btn_release.draw(screen)

    pygame.display.flip()
    clock.tick(30)

# ==========================================
# 7. 安全釋放資源
# ==========================================
print("\n釋放硬體資源並關閉系統...")
cam.stop()
depth_stream.stop()
openni2.unload()
pygame.quit()
sys.exit()