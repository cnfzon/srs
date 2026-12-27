import { useCallback, useEffect, useRef, useState } from "react";
import { onValue, push, ref, remove, serverTimestamp, set, update } from "firebase/database";
import { rtdb } from "@/lib/firebase";
import type {
  EstopStatus, LinkStatus, RawSensorData, RobotAction, RobotState, TelemetryData,
} from "@/types/remote-control";

/** 超過這個時間沒收到機器人的狀態回報，就視為離線 */
const HEARTBEAT_TIMEOUT_MS = 5000;
/** 急停送出後，超過這個時間沒收到確認就警告 */
const ESTOP_CONFIRM_MS = 3000;
/** 操作端心跳。機器人收不到時會停下 AUTO／WORK 並鎖定 */
const OPERATOR_HEARTBEAT_MS = 1000;
export const MAX_MOVE_CM = 30;

const newId = () => push(ref(rtdb)).key as string;

function parseTelemetry(payload: unknown): TelemetryData | null {
  if (typeof payload !== "string") return null;
  try {
    const raw: RawSensorData = JSON.parse(atob(payload));
    return {
      status: (raw.status ?? "idle").toUpperCase(),
      x: raw.target_coordinates?.x ?? 0,
      y: raw.target_coordinates?.y ?? 0,
      z: raw.target_coordinates?.z ?? 0,
      count: raw.total_quantity ?? 0,
      conf: raw.target_confidence ? raw.target_confidence.toFixed(2) : "N/A",
    };
  } catch {
    return null;
  }
}

/** 只能給操作員使用：一般使用者沒有讀寫權限 */
export function useRemoteControl(uid: string) {
  const [robot, setRobot] = useState<RobotState | null>(null);
  const [handshakeDone, setHandshakeDone] = useState(false);
  const [rawTelemetry, setRawTelemetry] = useState<TelemetryData | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [browserOnline, setBrowserOnline] = useState(false);
  const [pendingEstop, setPendingEstop] = useState<{ id: string; sentAt: number } | null>(null);
  const [message, setMessage] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const clockOffset = useRef(0);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    const stopOffset = onValue(ref(rtdb, ".info/serverTimeOffset"), (s) => {
      clockOffset.current = s.val() ?? 0;
    });
    const stopOnline = onValue(ref(rtdb, ".info/connected"), (s) => setBrowserOnline(s.val() === true));
    return () => {
      clearInterval(timer);
      stopOffset();
      stopOnline();
    };
  }, []);

  useEffect(() => {
    const bridge = ref(rtdb, "command_bridge");
    return onValue(
      bridge,
      (snapshot) => {
        const value = snapshot.val() ?? {};
        setRobot(value.robot_state ?? null);
        setRawTelemetry(parseTelemetry(value.payload));
        setHandshakeDone(value.cmd === "C" && value.src === "local");
        if (value.cmd === "A" && value.src === "local") {
          update(bridge, { cmd: "B", src: "web" }).catch(() => setMessage("交握失敗，請重新整理頁面"));
        }
      },
      () => setMessage("無法讀取機器人狀態，請確認你仍在操作員名單中")
    );
  }, []);

  // 這個頁面開著且連線正常時才送心跳，關掉頁面或斷網就會停
  useEffect(() => {
    if (!browserOnline) return;
    const beat = () =>
      set(ref(rtdb, "command_bridge/operator_heartbeat"), { uid, ts: serverTimestamp() }).catch(() => {});
    beat();
    const timer = setInterval(beat, OPERATOR_HEARTBEAT_MS);
    return () => clearInterval(timer);
  }, [uid, browserOnline]);

  // 所有「已連線」「即時」的判斷都以心跳為準，資料庫裡的舊資料不算
  const serverNow = now + clockOffset.current;
  const robotOnline = browserOnline && !!robot && serverNow - robot.heartbeat < HEARTBEAT_TIMEOUT_MS;
  const linkStatus: LinkStatus = !robotOnline ? "OFFLINE" : handshakeDone ? "CONNECTED" : "HANDSHAKING";
  const simulated = robotOnline && robot.simulated;

  let estopStatus: EstopStatus = "READY";
  if (robotOnline && robot.estop_latched) estopStatus = "STOPPED";
  else if (pendingEstop && robot?.estop_ack_id !== pendingEstop.id) {
    estopStatus = now - pendingEstop.sentAt < ESTOP_CONFIRM_MS ? "SENDING" : "UNCONFIRMED";
  }

  // 影像：機器人上線才發起連線；模擬模式沒有影像
  const wantsVideo = robotOnline && !simulated;
  useEffect(() => {
    if (!wantsVideo) return;
    let closed = false;
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }],
    });
    pc.oniceconnectionstatechange = () => {
      if (["disconnected", "failed", "closed"].includes(pc.iceConnectionState)) setStream(null);
    };
    pc.ontrack = (event) => setStream(event.streams[0]);

    const stopAnswer = onValue(ref(rtdb, "webrtc_signaling/answer"), async (snapshot) => {
      const answer = snapshot.val();
      if (answer && pc.signalingState === "have-local-offer") {
        await pc.setRemoteDescription(answer).catch((error) => console.error("WebRTC Answer 設定失敗:", error));
      }
    });

    const call = async () => {
      await remove(ref(rtdb, "webrtc_signaling"));
      if (closed) return;
      await pc.setLocalDescription(await pc.createOffer({ offerToReceiveVideo: true }));
      await new Promise<void>((resolve) => {
        const done = () => pc.iceGatheringState === "complete" && resolve();
        pc.addEventListener("icegatheringstatechange", done);
        setTimeout(resolve, 2000);
        done();
      });
      if (closed || !pc.localDescription) return;
      const { type, sdp } = pc.localDescription;
      await set(ref(rtdb, "webrtc_signaling/offer"), { type, sdp });
    };
    call().catch((error) => !closed && console.error("影像連線失敗:", error));

    return () => {
      closed = true;
      stopAnswer();
      pc.close();
      setStream(null);
    };
  }, [wantsVideo]);

  const sendAction = async (action: RobotAction, dist?: number) => {
    setMessage("");
    if (linkStatus !== "CONNECTED") return setMessage("機器人未連線，指令沒有送出");
    if (estopStatus !== "READY") return setMessage("急停處理中，指令沒有送出");
    if (action === "MOVE" && !(typeof dist === "number" && Math.abs(dist) <= MAX_MOVE_CM)) {
      return setMessage(`移動距離必須在 ±${MAX_MOVE_CM} 公分以內`);
    }
    try {
      await set(ref(rtdb, "command_bridge/action_cmd"), {
        id: newId(),
        action,
        ts: Math.round(Date.now() + clockOffset.current),
        uid,
        ...(action === "MOVE" ? { dist } : {}),
      });
    } catch {
      setMessage("指令被拒絕，沒有送出");
    }
  };

  const sendEstop = useCallback(() => {
    const id = newId();
    setPendingEstop({ id, sentAt: Date.now() });
    setNow(Date.now());
    set(ref(rtdb, "command_bridge/estop_cmd"), { id, ts: Math.round(Date.now() + clockOffset.current), uid }).catch(() =>
      setMessage("急停指令被拒絕，沒有送出")
    );
  }, [uid]);

  return {
    telemetry: robotOnline ? rawTelemetry : null,
    stream: robotOnline ? stream : null,
    robot: robotOnline ? robot : null,
    linkStatus,
    simulated,
    estopStatus,
    message,
    sendAction,
    sendEstop,
  };
}
