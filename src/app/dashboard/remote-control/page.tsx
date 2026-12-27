'use client';

import React from 'react';
import { MAX_MOVE_CM, useRemoteControl } from '@/hooks/useRemoteControl';
import { useSession } from '@/hooks/useSession';
import { LiveCamera } from '@/components/remote-control/LiveCamera';
import { CommandPanel } from '@/components/remote-control/CommandPanel';
import { EmergencyStop } from '@/components/remote-control/EmergencyStop';
import { TelemetryOverlay } from '@/components/remote-control/TelemetryOverlay';

export default function RemoteControlPage() {
  const { user, isOperator } = useSession();
  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      <div className="pb-2 border-b border-slate-700">
        <h1 className="text-3xl font-black text-white tracking-tighter">機器人遠端操作</h1>
        <p className="text-slate-400 text-sm">只開放給操作員名單中的帳號</p>
      </div>
      {isOperator ? (
        <RemoteControlConsole uid={user.uid} />
      ) : (
        <div className="rounded-xl border border-slate-700 bg-slate-800 p-8 text-slate-300">
          <p className="font-bold text-white">你的帳號沒有操作機器人的權限。</p>
          <p className="mt-2 text-sm">為了安全，機器人的狀態、影像與控制只開放給專案擁有者指定的操作員。</p>
        </div>
      )}
    </div>
  );
}

function RemoteControlConsole({ uid }: { uid: string }) {
  const { telemetry, stream, robot, linkStatus, simulated, estopStatus, message, sendAction, sendEstop } =
    useRemoteControl(uid);
  const sequence = robot?.work_running ? 'WORK 執行中' : robot?.auto_running ? 'AUTO 執行中' : '待命';

  return (
    <>
      {simulated && (
        <div role="status" className="rounded-xl border-2 border-amber-400 bg-amber-400/10 px-4 py-3 font-black text-amber-300">
          模擬，未連接機器人：以下狀態與數據由模擬程式產生
        </div>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <div className="relative">
            <LiveCamera stream={stream} simulated={simulated} />
            <TelemetryOverlay telemetry={telemetry} />
          </div>
          <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
            <StatCard label="機器人狀態" value={!robot ? '離線' : robot.estop_latched ? '已鎖定' : sequence} />
            <StatCard label="累積移動（到上限會鎖定）" value={robot ? `${robot.travel_cm} / ${robot.max_travel_cm} cm` : '—'} />
            <StatCard label="目標座標 (X, Y, 深度)" value={telemetry ? `(${telemetry.x}, ${telemetry.y}, ${telemetry.z})` : '—'} />
            <StatCard label="偵測數量" value={telemetry ? String(telemetry.count) : '—'} />
          </div>
        </div>

        <div className="space-y-6">
          <CommandPanel
            linkStatus={linkStatus}
            disabled={linkStatus !== 'CONNECTED' || estopStatus !== 'READY'}
            maxMoveCm={MAX_MOVE_CM}
            onAction={sendAction}
          />
          {message && <p role="alert" className="text-sm font-bold text-red-400">{message}</p>}
          <EmergencyStop status={estopStatus} reason={robot?.halt_reason} onStop={sendEstop} />
        </div>
      </div>
    </>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-slate-800 p-4 rounded-xl border border-slate-700 shadow-lg">
      <span className="text-[10px] text-slate-400 block mb-1 font-bold tracking-widest">{label}</span>
      <span className="text-xl font-bold font-mono text-white">{value}</span>
    </div>
  );
}
