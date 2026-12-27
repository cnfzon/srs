"use client";

import { useState } from "react";
import { AlertCircle, Camera, Loader2, Search, WashingMachine } from "lucide-react";
import { QrScanner } from "@/components/redeem/QrScanner";
import { useLoans } from "@/hooks/useLoans";
import type { Loan } from "@/hooks/useLoans";
import { useSession } from "@/hooks/useSession";
import { useStations } from "@/hooks/useStations";
import { callApi, errorMessage } from "@/lib/api";
import type { LoanStatus } from "@/lib/returns";
import type { Station } from "@/types/station";

type OpenStatus = Exclude<LoanStatus, "AVAILABLE">;

const COLUMNS: { status: OpenStatus; title: string; next: LoanStatus; action: string }[] = [
  { status: "REDEEMED", title: "已領取，等待歸還", next: "RETURNED", action: "確認歸還" },
  { status: "RETURNED", title: "已歸還，等待清洗", next: "WASHING", action: "開始清洗" },
  { status: "WASHING", title: "清洗中", next: "AVAILABLE", action: "清洗完成，加回庫存" },
];

export default function ReturnsPage() {
  const { isStaff } = useSession();
  if (!isStaff) return <p className="text-slate-300">只有據點人員可以處理歸還與清洗。</p>;
  return <ReturnsBoard />;
}

function ReturnsBoard() {
  const { loans, error } = useLoans();
  const { stations } = useStations();
  const [filter, setFilter] = useState("");
  const [scanning, setScanning] = useState(false);
  const keyword = filter.trim();
  const visible = (loans ?? []).filter((loan) => loan.id.startsWith(keyword));

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h1 className="flex items-center gap-3 text-3xl font-black text-white">
          <WashingMachine className="h-7 w-7 text-emerald-400" /> 歸還與清洗
        </h1>
        <p className="text-slate-400">容器歸還並清洗完成後才會加回庫存。歸還和清洗中的容器還不能借出。</p>
      </div>

      <div className="max-w-xl space-y-3">
        {scanning && <QrScanner onScan={(code) => { setFilter(code); setScanning(false); }} />}
        <div className="flex gap-3">
          <label className="relative flex-1">
            <Search className="absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="代碼" placeholder="輸入代碼尋找"
              className="w-full rounded-2xl border border-white/10 bg-slate-900 py-3 pl-11 pr-4 font-mono text-sm text-white outline-none focus:border-emerald-500" />
          </label>
          <button type="button" onClick={() => setScanning((on) => !on)}
            className="flex items-center gap-2 rounded-2xl bg-white/10 px-5 text-sm font-bold text-white hover:bg-white/20">
            <Camera className="h-4 w-4" /> {scanning ? "停止" : "掃描"}
          </button>
        </div>
        {keyword && loans && visible.length === 0 && (
          <p role="status" className="text-sm text-amber-300">找不到這個代碼。可能還沒核銷，或已經完成清洗。</p>
        )}
      </div>

      {error && <p role="alert" className="font-bold text-red-400">{error}</p>}
      {!loans && !error && <Loader2 className="h-8 w-8 animate-spin text-emerald-500" />}
      {loans && (
        <div className="grid gap-6 lg:grid-cols-3">
          {COLUMNS.map((column) => {
            const rows = visible.filter((loan) => loan.status === column.status);
            return (
              <section key={column.status} aria-label={column.title} className="space-y-3 rounded-3xl border border-white/10 bg-white/5 p-4">
                <h2 className="flex justify-between px-1 text-sm font-black text-white">
                  {column.title} <span className="text-slate-400">{rows.length} 筆</span>
                </h2>
                {rows.length === 0 && <p className="px-1 text-sm text-slate-500">目前沒有</p>}
                {rows.map((loan) => (
                  <LoanCard key={`${loan.id}-${loan.status}`} loan={loan} column={column} stations={stations} />
                ))}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

function LoanCard({ loan, column, stations }: { loan: Loan; column: (typeof COLUMNS)[number]; stations: Station[] }) {
  const [counts, setCounts] = useState<Record<string, number>>(() =>
    Object.fromEntries(loan.items.map((item) => [item.name, item.quantity]))
  );
  const stationExists = stations.some((station) => station.id === loan.stationId);
  const [picked, setPicked] = useState("");
  const stationId = picked || (stationExists ? loan.stationId : "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const returning = column.status === "REDEEMED";
  // 歸還時可選據點；清洗完成時只有原據點被刪除才需要重選
  const choosesStation = returning || (column.next === "AVAILABLE" && !stationExists);

  const advance = async () => {
    setBusy(true);
    setMessage("");
    try {
      await callApi(`/api/reservations/${loan.id}/advance`, {
        to: column.next,
        ...(choosesStation ? { stationId } : {}),
        ...(returning ? { items: loan.items.map(({ name }) => ({ name, quantity: counts[name] })) } : {}),
      });
    } catch (cause) {
      setMessage(errorMessage(cause));
      setBusy(false);
    }
  };

  return (
    <article className="space-y-3 rounded-2xl border border-white/10 bg-slate-900/70 p-4 text-sm">
      <div className="flex justify-between gap-2 text-xs text-slate-400">
        <span>{new Date(loan.redeemedAt).toLocaleString("zh-TW", { dateStyle: "short", timeStyle: "short" })} 領取</span>
        <span className="truncate font-mono" title={loan.id}>{loan.id.slice(0, 8)}</span>
      </div>
      <ul className="space-y-2">
        {loan.items.map((item) => (
          <li key={item.name} className="flex items-center justify-between gap-2 text-white">
            <span className="font-bold">{item.name}</span>
            {returning ? (
              <span className="flex items-center gap-2 text-xs text-slate-400">
                <input type="number" min={0} max={item.quantity} value={counts[item.name]} aria-label={`${item.name}歸還數量`}
                  onChange={(e) => setCounts((prev) => ({ ...prev, [item.name]: Number(e.target.value) }))}
                  className="w-14 rounded-lg border border-white/10 bg-black/40 p-1.5 text-center font-mono text-emerald-400 outline-none focus:border-emerald-500" />
                / {item.quantity} {item.unit}
              </span>
            ) : (
              <span className="font-mono">{item.quantity} {item.unit}</span>
            )}
          </li>
        ))}
      </ul>
      {choosesStation ? (
        <label className="block text-xs text-slate-400">
          歸還據點
          <select value={stationId} onChange={(e) => setPicked(e.target.value)}
            className="mt-1 w-full rounded-lg border border-white/10 bg-black/40 p-2 text-white outline-none focus:border-emerald-500">
            <option value="" disabled>請選擇據點</option>
            {stations.map((station) => <option key={station.id} value={station.id}>{station.name}</option>)}
          </select>
        </label>
      ) : (
        <p className="text-xs text-slate-400">歸還據點：{loan.stationName}</p>
      )}
      {message && (
        <p role="alert" className="flex items-center gap-2 text-xs font-bold text-red-400"><AlertCircle className="h-4 w-4 shrink-0" /> {message}</p>
      )}
      <button type="button" onClick={advance} disabled={busy || (choosesStation && !stationId)}
        className="flex w-full items-center justify-center rounded-xl bg-emerald-600 py-2.5 font-bold text-white hover:bg-emerald-500 disabled:opacity-50">
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : column.action}
      </button>
    </article>
  );
}
