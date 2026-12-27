"use client";

import { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";

/** 用鏡頭掃描 QR Code，掃到一次就回傳 */
export function QrScanner({ onScan }: { onScan: (code: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;

    const start = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      } catch {
        setError("無法使用鏡頭，請允許鏡頭權限，或改用手動輸入代碼");
        return;
      }
      const video = videoRef.current;
      if (stopped || !video) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      video.srcObject = stream;
      await video.play().catch(() => {});
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d", { willReadFrequently: true });
      timer = setInterval(() => {
        if (!context || !video.videoWidth) return;
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        context.drawImage(video, 0, 0);
        const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(data, width, height)?.data;
        if (code) {
          clearInterval(timer);
          onScan(code);
        }
      }, 200);
    };
    start();

    return () => {
      stopped = true;
      clearInterval(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [onScan]);

  if (error) return <p role="alert" className="text-sm text-red-400">{error}</p>;
  return <video ref={videoRef} muted playsInline className="w-full rounded-2xl bg-black" />;
}
