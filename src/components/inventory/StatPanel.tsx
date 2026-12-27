"use client";

import { Boxes, Layers, MapPin } from "lucide-react";
import type { Station } from "@/types/station";

/** 全部據點的加總。數字都直接由庫存資料算出 */
export function StatPanel({ stations }: { stations: Station[] }) {
  const itemNames = new Set(stations.flatMap((station) => station.inventory.map((item) => item.name)));
  const stats = [
    { label: "據點數", value: stations.length, icon: MapPin },
    { label: "可借用容器總數", value: stations.reduce((sum, station) => sum + station.quantity, 0), icon: Boxes },
    { label: "容器品項數", value: itemNames.size, icon: Layers },
  ];

  return (
    <dl className="flex h-full flex-col gap-4">
      {stats.map((stat) => (
        <div key={stat.label} className="flex flex-1 items-center gap-4 rounded-3xl border border-white/5 bg-[#0b1220]/50 p-4">
          <stat.icon className="h-6 w-6 shrink-0 text-blue-400" />
          <dt className="flex-1 text-sm font-bold text-slate-400">{stat.label}</dt>
          <dd className="text-2xl font-black text-white">{stat.value.toLocaleString()}</dd>
        </div>
      ))}
    </dl>
  );
}
