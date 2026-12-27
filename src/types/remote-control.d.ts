export interface RawSensorData {
  target_coordinates?: { x: number; y: number; z: number };
  total_quantity?: number;
  target_confidence?: number;
  status?: string;
}

export interface TelemetryData {
  status: string;
  x: number;
  y: number;
  z: number;
  count: number;
  conf: string;
}

/** 機器人鎖定的原因，和 script/robot_guard.py 的 HALT_REASONS 對應 */
export type HaltReason = "ESTOP" | "LINK_LOST" | "MOVE_LIMIT";

/** 機器人每秒回報一次，網頁沒有權限寫入 */
export interface RobotState {
  heartbeat: number;
  estop_latched: boolean;
  estop_ack_id?: string;
  halt_reason?: HaltReason;
  travel_cm: number;
  max_travel_cm: number;
  auto_running: boolean;
  work_running: boolean;
  simulated: boolean;
}

export type RobotAction =
  | "DETECT" | "STANDBY" | "TAKE"
  | "ROTATE_FRONT" | "ROTATE_BACK"
  | "GRAB" | "RELEASE"
  | "MOVE" | "AUTO" | "WORK";

export type LinkStatus = "OFFLINE" | "HANDSHAKING" | "CONNECTED";

/** STOPPED 只會在機器人回報已鎖定時出現 */
export type EstopStatus = "READY" | "SENDING" | "UNCONFIRMED" | "STOPPED";
