import React from 'react';
import type { EstopStatus, HaltReason } from '@/types/remote-control';

interface Props {
  status: EstopStatus;
  /** 機器人回報的鎖定原因 */
  reason?: HaltReason;
  onStop: () => void;
}

const REASON: Record<HaltReason, string> = {
  ESTOP: '有人按下急停。',
  LINK_LOST: '機器人收不到操作端的連線，已自動停下。',
  MOVE_LIMIT: '累積移動距離達到上限，已自動停下。',
};

const VIEW: Record<EstopStatus, { label: string; note: string; className: string }> = {
  READY: {
    label: '緊急停止',
    note: '',
    className: 'bg-red-600 border-red-800 text-white hover:bg-red-500 shadow-lg shadow-red-900/40',
  },
  SENDING: {
    label: '已送出，等待機器人確認…',
    note: '機器人還沒有確認停止。',
    className: 'bg-amber-600 border-amber-800 text-white',
  },
  UNCONFIRMED: {
    label: '未收到確認，再送一次',
    note: '機器人可能仍在動作！請立刻使用現場的實體急停裝置或切斷電源。',
    className: 'bg-red-600 border-red-800 text-white animate-pulse',
  },
  STOPPED: {
    label: '機器人已確認停止',
    note: '必須由現場人員在機器人端按「現場解除急停」才能恢復。',
    className: 'bg-slate-700 border-slate-900 text-slate-200',
  },
};

export const EmergencyStop: React.FC<Props> = ({ status, reason, onStop }) => {
  const view = VIEW[status];
  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={onStop}
        className={`w-full py-6 px-3 rounded-xl text-xl font-black transition-all duration-300 border-b-8 active:border-b-0 active:translate-y-1 ${view.className}`}
      >
        {view.label}
      </button>
      {view.note && (
        <p role="alert" className="text-sm font-bold text-amber-300">
          {status === 'STOPPED' && reason && REASON[reason]}
          {view.note}
        </p>
      )}
      <p className="text-xs text-slate-400">
        這是透過網路傳送的軟體急停，會受連線影響，不能取代機器人上的實體急停裝置。
      </p>
    </div>
  );
};
