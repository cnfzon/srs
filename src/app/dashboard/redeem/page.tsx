"use client";

import { useCallback, useState } from "react";
import { AlertCircle, Camera, CheckCircle2, Loader2, ScanLine } from "lucide-react";
import { QrScanner } from "@/components/redeem/QrScanner";
import { useExpiryRelease } from "@/hooks/useExpiryRelease";
import { useSession } from "@/hooks/useSession";
import { callApi, errorMessage } from "@/lib/api";
import type { StockItem } from "@/lib/stock";

type Result = { ok: true; stationName: string; items: StockItem[] } | { ok: false; message: string };

export default function RedeemPage() {
  const { isStaff } = useSession();
  if (!isStaff) return <p className="text-slate-300">只有據點人員可以核銷預約。</p>;
  return <RedeemForm />;
}

function RedeemForm() {
  const [code, setCode] = useState("");
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  useExpiryRelease();

  const redeem = useCallback(async (value: string) => {
    setScanning(false);
    setBusy(true);
    setResult(null);
    try {
      const data = await callApi<{ stationName: string; items: StockItem[] }>("/api/reservations/redeem", { code: value.trim() });
      setResult({ ok: true, ...data });
      setCode("");
    } catch (cause) {
      setResult({ ok: false, message: errorMessage(cause) });
    } finally {
      setBusy(false);
    }
  }, []);

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <div className="space-y-2">
        <h1 className="flex items-center gap-3 text-3xl font-black text-white">
          <ScanLine className="h-7 w-7 text-emerald-400" /> 核銷預約
        </h1>
        <p className="text-slate-400">掃描領取人的 QR Code，或輸入代碼。每筆預約只能核銷一次。</p>
      </div>

      <div className="space-y-4 rounded-3xl border border-white/10 bg-white/5 p-6">
        {scanning && <QrScanner onScan={redeem} />}
        <button type="button" onClick={() => setScanning((on) => !on)}
          className="flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 py-4 font-bold text-white hover:bg-emerald-500">
          <Camera className="h-5 w-5" /> {scanning ? "停止掃描" : "用鏡頭掃描"}
        </button>
        <form onSubmit={(e) => { e.preventDefault(); redeem(code); }} className="flex gap-3">
          <input value={code} onChange={(e) => setCode(e.target.value)} aria-label="預約代碼" placeholder="或輸入預約代碼" required
            className="min-w-0 flex-1 rounded-2xl border border-white/10 bg-slate-900 p-4 font-mono text-sm text-white outline-none focus:border-emerald-500" />
          <button type="submit" disabled={busy} className="rounded-2xl bg-white/10 px-6 font-bold text-white hover:bg-white/20 disabled:opacity-50">
            {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : "核銷"}
          </button>
        </form>
      </div>

      {result?.ok && (
        <div role="status" className="rounded-3xl border border-emerald-500/30 bg-emerald-500/10 p-6">
          <p className="flex items-center gap-2 text-lg font-black text-emerald-400"><CheckCircle2 className="h-6 w-6" /> 核銷成功，請交付以下容器</p>
          <p className="mt-2 text-sm text-slate-300">預約據點：{result.stationName}</p>
          <ul className="mt-2 space-y-1 text-white">
            {result.items.map((item) => <li key={item.name}>{item.name} × {item.quantity} {item.unit}</li>)}
          </ul>
        </div>
      )}
      {result && !result.ok && (
        <p role="alert" className="flex items-center gap-2 rounded-3xl border border-red-500/30 bg-red-500/10 p-6 font-bold text-red-400">
          <AlertCircle className="h-6 w-6 shrink-0" /> {result.message}
        </p>
      )}
    </div>
  );
}
