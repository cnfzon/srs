"use client";

import { Package, ShieldAlert, TriangleAlert } from "lucide-react";
import { StatusBadge } from "@/components/ui/StatusBadge";
import type { StockStatus } from "@/lib/stock";
import type { Station } from "@/types/station";

interface InventoryCardProps {
  station: Station;
  /** 沒有編輯權限時不傳，卡片就不能點 */
  onEdit?: (station: Station) => void;
}

const ICON: Record<StockStatus, React.ReactNode> = {
  CRITICAL: <ShieldAlert className="h-5 w-5 text-red-400" />,
  WARNING: <TriangleAlert className="h-5 w-5 text-amber-300" />,
  STABLE: <Package className="h-5 w-5 text-blue-400" />,
};

export function InventoryCard({ station, onEdit }: InventoryCardProps) {
  return (
    <button
      type="button"
      disabled={!onEdit}
      onClick={() => onEdit?.(station)}
      className="group w-full text-left rounded-[2.5rem] border border-white/5 bg-[#0b1220]/50 p-6 shadow-2xl transition-all duration-300 enabled:hover:border-blue-500/30"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="h-10 w-10 shrink-0 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center">
          {ICON[station.status]}
        </div>
        <StatusBadge status={station.status} />
      </div>
      <div className="mt-4 text-xs font-bold text-slate-500">{station.category}</div>
      <div className="text-lg font-black text-white tracking-tight">{station.name}</div>

      <div className="mt-6 text-4xl font-black tracking-tighter text-white">
        {station.quantity.toLocaleString()} <span className="text-sm text-slate-500">個容器</span>
      </div>
      <ul className="mt-3 space-y-1 text-xs text-slate-400">
        {station.inventory.map((item) => (
          <li key={item.name} className="flex justify-between">
            <span>{item.name}</span>
            <span className="font-mono">{item.quantity} {item.unit}</span>
          </li>
        ))}
      </ul>
      <div className="mt-4 text-[10px] text-slate-500">
        最後更新：{station.updatedAt ? new Date(station.updatedAt).toLocaleString("zh-TW") : "—"}
      </div>
    </button>
  );
}
