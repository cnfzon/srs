"use client";

import { useState } from "react";
import dynamic from "next/dynamic";

const GripperScene = dynamic(() => import("@/components/3d-view/GripperScene"), {
  ssr: false,
  loading: () => <p className="flex h-full items-center justify-center text-sm text-white">3D 模型載入中...</p>,
});

export default function GripperModelPage() {
  const [ascii, setAscii] = useState(false);

  return (
    <div className="flex h-[calc(100vh-110px)] min-h-[500px] flex-col gap-4">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-black text-white">夾爪機構 3D 模型</h1>
          <p className="text-sm text-slate-400">設計模型的展示，沒有連接機器人，也不是即時資料。可拖曳旋轉、滾輪縮放。</p>
        </div>
        <button type="button" onClick={() => setAscii((on) => !on)}
          className="shrink-0 rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-xs font-bold text-white hover:bg-white/10">
          {ascii ? "切換為一般顯示" : "切換為字元風格"}
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden rounded-3xl border border-white/10 bg-black">
        <GripperScene ascii={ascii} />
      </div>
    </div>
  );
}
