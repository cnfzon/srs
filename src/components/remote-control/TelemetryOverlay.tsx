import React from 'react';
import type { TelemetryData } from '@/types/remote-control';

interface Props {
  telemetry: TelemetryData | null;
}

export const TelemetryOverlay: React.FC<Props> = ({ telemetry }) => {
  if (!telemetry) return null;
  const { status, x, y, z, conf, count } = telemetry;

  return (
    <div className="absolute inset-0 pointer-events-none p-4 font-mono z-10">
      <div className="absolute top-4 right-4 flex flex-col items-end gap-2">
        <div className="bg-slate-800/90 text-sky-300 px-2 py-1 rounded text-xs border border-slate-700 shadow-md">信心值: {conf}</div>
        <div className="bg-slate-800/90 text-sky-300 px-2 py-1 rounded text-xs border border-slate-700 shadow-md">數量: {count}</div>
      </div>

      {status !== 'IDLE' && (
        <div
          className="absolute border-2 border-sky-400 rounded-full w-12 h-12 -translate-x-1/2 -translate-y-1/2 flex items-center justify-center animate-pulse"
          style={{ left: `${(x / 640) * 100}%`, top: `${(y / 480) * 100}%` }}
        >
          <div className="w-1 h-1 bg-sky-400 rounded-full"></div>
        </div>
      )}

      <div className="absolute bottom-4 left-4 bg-slate-900/90 border-l-4 border-sky-500 p-2 text-[10px] rounded shadow-xl">
        <div className="text-sky-400 tracking-widest mb-1 font-black">目標位置</div>
        <div className="text-slate-300 flex gap-3">
          <span>X: <b className="text-white">{x}</b></span>
          <span>Y: <b className="text-white">{y}</b></span>
          <span>深度: <b className="text-white">{z} mm</b></span>
        </div>
      </div>
    </div>
  );
};
