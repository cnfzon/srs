"use client";

import { useEffect, useMemo, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import {
  AlertCircle, CheckCircle2, ClipboardList, Clock3, Container, Copy, Loader2, MapPin, Minus, Plus, Recycle,
} from "lucide-react";
import { collection, onSnapshot, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { callApi, errorMessage } from "@/lib/api";
import { HOLD_MINUTES, MAX_PER_ITEM, STATUS_LABEL } from "@/lib/stock";
import type { StockItem } from "@/lib/stock";
import { useExpiryRelease } from "@/hooks/useExpiryRelease";
import { useLoans } from "@/hooks/useLoans";
import { useSession } from "@/hooks/useSession";
import { useStations } from "@/hooks/useStations";

type Reservation = { id: string; stationName: string; items: StockItem[]; expireAt: number };

/** 目前登入者的有效預約。資料來自 Firestore，重新整理後 QR Code 仍在 */
function useMyReservation(uid: string) {
  const [reservation, setReservation] = useState<Reservation | null | undefined>(undefined);
  useEffect(
    () =>
      onSnapshot(
        query(collection(db, "requests"), where("uid", "==", uid), where("status", "==", "PENDING")),
        (snapshot) => {
          const active = snapshot.docs.find((entry) => entry.get("holdUntil"));
          setReservation(
            active
              ? {
                  id: active.id,
                  stationName: active.get("stationName"),
                  items: active.get("items"),
                  expireAt: active.get("holdUntil").toMillis(),
                }
              : null
          );
        },
        () => setReservation(null)
      ),
    [uid]
  );
  return reservation;
}

export default function RequestPage() {
  const { user } = useSession();
  const reservation = useMyReservation(user.uid);
  const [closedNotice, setClosedNotice] = useState("");
  useExpiryRelease();

  return (
    <div className="mx-auto max-w-4xl space-y-8 p-4 pb-20">
      <div className="space-y-2">
        <h1 className="flex items-center gap-3 text-3xl font-black text-white">
          <Recycle className="h-7 w-7 text-emerald-400" /> 循環容器預約領取
        </h1>
        <p className="text-slate-400">
          預約後庫存會為你保留 {HOLD_MINUTES} 分鐘，逾時自動釋放。每人一次一筆，每個品項最多 {MAX_PER_ITEM} 個。
        </p>
      </div>
      <BorrowedList uid={user.uid} />
      {closedNotice && !reservation && (
        <p role="status" className="rounded-2xl border border-white/10 bg-white/5 p-4 text-sm font-bold text-slate-200">{closedNotice}</p>
      )}
      {reservation === undefined ? (
        <Loader2 className="mx-auto h-8 w-8 animate-spin text-emerald-500" />
      ) : reservation ? (
        <ReservationTicket key={reservation.id} reservation={reservation} onClosed={setClosedNotice} />
      ) : (
        <ReservationForm onCreated={() => setClosedNotice("這筆預約已結束（已領取、取消或逾時）。")} />
      )}
    </div>
  );
}

/** 已領取、還沒歸還的容器。歸還時據點人員用代碼找到這筆紀錄 */
function BorrowedList({ uid }: { uid: string }) {
  const { loans } = useLoans(uid);
  if (!loans?.length) return null;
  return (
    <section className="space-y-4 rounded-3xl border border-sky-500/30 bg-sky-500/5 p-6">
      <h2 className="font-black text-white">借用中，歸還時請出示代碼</h2>
      {loans.map((loan) => (
        <div key={loan.id} className="flex items-center gap-5">
          <div className="shrink-0 rounded-2xl bg-white p-3"><QRCodeSVG value={loan.id} size={88} /></div>
          <div className="min-w-0 text-sm">
            <p className="font-bold text-white">{loan.items.map((item) => `${item.name} × ${item.quantity}`).join("、")}</p>
            <p className="text-slate-400">領取據點：{loan.stationName}</p>
            <p className="break-all font-mono text-xs text-sky-300 select-all">{loan.id}</p>
          </div>
        </div>
      ))}
    </section>
  );
}

function ReservationForm({ onCreated }: { onCreated: () => void }) {
  const { stations, loading, error: stationsError } = useStations();
  const [stationId, setStationId] = useState("");
  const [selected, setSelected] = useState<Record<string, number>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const station = stations.find((candidate) => candidate.id === stationId);
  // 庫存可能在挑選途中變少，數量以目前庫存為上限
  const chosen = useMemo(
    () =>
      (station?.inventory ?? [])
        .map((item) => ({ ...item, quantity: Math.min(selected[item.name] ?? 0, item.quantity) }))
        .filter((item) => item.quantity > 0),
    [station, selected]
  );
  const countOf = (name: string) => chosen.find((item) => item.name === name)?.quantity ?? 0;

  const submit = async () => {
    setSubmitting(true);
    setError("");
    try {
      await callApi("/api/reservations", {
        stationId,
        items: chosen.map(({ name, quantity }) => ({ name, quantity })),
      });
      onCreated();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) return <Loader2 className="mx-auto h-8 w-8 animate-spin text-emerald-500" />;

  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
      <div className="space-y-6 lg:col-span-8">
        <div className="rounded-3xl border border-white/10 bg-white/5 p-6">
          <label htmlFor="station" className="mb-4 flex items-center gap-2 text-sm font-bold text-slate-300">
            <MapPin className="h-4 w-4 text-emerald-400" /> 選擇據點
          </label>
          <select
            id="station"
            value={stationId}
            onChange={(e) => {
              setStationId(e.target.value);
              setSelected({});
            }}
            className="w-full rounded-2xl border border-white/10 bg-slate-900 p-4 text-white focus:border-emerald-500 focus:outline-none"
          >
            <option value="" disabled>請選擇據點...</option>
            {stations.map((s) => (
              <option key={s.id} value={s.id}>{s.name}（{STATUS_LABEL[s.status]}）</option>
            ))}
          </select>
          {stationsError && <p role="alert" className="mt-3 text-sm text-red-400">{stationsError}</p>}
        </div>

        {station && (
          <div className="space-y-4">
            <h2 className="flex items-center gap-2 px-2 text-sm font-bold text-slate-300">
              <ClipboardList className="h-4 w-4 text-emerald-400" /> 可預約的容器
            </h2>
            {station.inventory.length === 0 && <p className="px-2 text-sm text-slate-500">這個據點還沒有設定容器品項。</p>}
            <div className="grid gap-3">
              {station.inventory.map((item) => {
                const count = countOf(item.name);
                const limit = Math.min(item.quantity, MAX_PER_ITEM);
                const setCount = (next: number) => setSelected((prev) => ({ ...prev, [item.name]: next }));
                return (
                  <div key={item.name} className="flex items-center justify-between rounded-2xl border border-white/5 bg-white/5 p-4">
                    <div className="flex items-center gap-3">
                      <div className="p-2 bg-emerald-500/10 rounded-xl text-emerald-400"><Container className="h-4 w-4" /></div>
                      <div>
                        <p className="font-bold text-white">{item.name}</p>
                        <p className="text-xs text-slate-500">目前可預約：{item.quantity} {item.unit}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-4 bg-black/20 p-1 rounded-xl border border-white/5">
                      <button type="button" aria-label={`減少 ${item.name}`} disabled={count <= 0} onClick={() => setCount(count - 1)}
                        className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/5 text-white hover:bg-white/10 disabled:opacity-30">
                        <Minus className="h-4 w-4" />
                      </button>
                      <span className="w-8 text-center font-mono font-bold text-emerald-400">{count}</span>
                      <button type="button" aria-label={`增加 ${item.name}`} disabled={count >= limit} onClick={() => setCount(count + 1)}
                        className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-30">
                        <Plus className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <div className="lg:col-span-4">
        <div className="sticky top-8 rounded-3xl border border-emerald-500/20 bg-emerald-500/5 p-6 shadow-2xl">
          <h2 className="mb-4 text-lg font-bold text-white">預約內容</h2>
          <div className="space-y-3 border-b border-white/10 pb-4">
            {chosen.map((item) => (
              <div key={item.name} className="flex justify-between text-sm">
                <span className="text-slate-400">{item.name}</span>
                <span className="font-mono text-white font-bold">x{item.quantity}</span>
              </div>
            ))}
            {chosen.length === 0 && <p className="text-center text-xs text-slate-500 py-4">尚未選擇品項</p>}
          </div>
          {error && (
            <p role="alert" className="mt-4 flex items-center gap-2 rounded-xl bg-red-500/10 p-3 text-xs text-red-400">
              <AlertCircle className="h-4 w-4 shrink-0" /> {error}
            </p>
          )}
          <button type="button" onClick={submit} disabled={chosen.length === 0 || submitting}
            className="mt-6 flex w-full items-center justify-center gap-3 rounded-2xl bg-emerald-600 py-4 font-bold text-white hover:bg-emerald-500 shadow-xl shadow-emerald-900/40 disabled:opacity-50">
            {submitting ? <Loader2 className="h-5 w-5 animate-spin" /> : "送出預約"}
          </button>
        </div>
      </div>
    </div>
  );
}

function ReservationTicket({ reservation, onClosed }: { reservation: Reservation; onClosed: (notice: string) => void }) {
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const remaining = Math.max(0, Math.ceil((reservation.expireAt - now) / 1000));

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // 倒數結束就請伺服器釋放，畫面會隨資料更新自動切換
  const expired = remaining === 0;
  useEffect(() => {
    if (expired) callApi("/api/reservations/release-expired").catch(() => {});
  }, [expired]);

  const cancel = async () => {
    if (!confirm("確定要取消這筆預約嗎？")) return;
    setBusy(true);
    try {
      await callApi(`/api/reservations/${reservation.id}/cancel`);
      onClosed("預約已取消，庫存已釋放。");
    } catch (cause) {
      setMessage(errorMessage(cause));
      setBusy(false);
    }
  };

  const copy = () =>
    navigator.clipboard.writeText(reservation.id).then(
      () => setMessage("代碼已複製"),
      () => setMessage("無法複製，請手動選取代碼")
    );

  return (
    <div className="flex flex-col items-center space-y-8">
      <div className="text-center">
        <CheckCircle2 className="mx-auto mb-4 h-12 w-12 text-emerald-500" />
        <h2 className="text-2xl font-black text-white">{expired ? "預約已逾時" : "預約成功，庫存已保留"}</h2>
        <p className="text-slate-400 text-sm">
          {expired ? "庫存正在釋放，請重新預約" : `請到「${reservation.stationName}」向據點人員出示 QR Code`}
        </p>
      </div>

      <div className={`rounded-[2.5rem] bg-white p-8 ${expired ? "opacity-20" : ""}`} data-testid="reservation-qr">
        <QRCodeSVG value={reservation.id} size={220} level="H" />
      </div>

      <div className="w-full max-w-sm rounded-3xl border border-white/10 bg-white/5 p-6 text-sm">
        <ul className="space-y-1 border-b border-white/5 pb-3">
          {reservation.items.map((item) => (
            <li key={item.name} className="flex justify-between">
              <span className="text-slate-300">{item.name}</span>
              <span className="font-mono font-bold text-white">{item.quantity} {item.unit}</span>
            </li>
          ))}
        </ul>
        <div className="flex justify-between gap-4 border-b border-white/5 py-3">
          <span className="text-slate-400 shrink-0">代碼</span>
          <span data-testid="reservation-code" className="font-mono text-xs font-bold text-emerald-400 break-all select-all">{reservation.id}</span>
        </div>
        <div className="flex justify-between py-3">
          <span className="text-slate-400">剩餘時間</span>
          <span className="flex items-center gap-1 font-mono font-semibold text-red-400">
            <Clock3 className="h-3 w-3" /> {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, "0")}
          </span>
        </div>
        {message && <p role="status" className="pb-3 text-xs text-slate-300">{message}</p>}
        <div className="grid grid-cols-2 gap-3">
          <button type="button" onClick={cancel} disabled={busy}
            className="rounded-2xl bg-white/5 px-4 py-3 text-xs font-bold text-white hover:bg-white/10 border border-white/5 disabled:opacity-50">
            取消預約
          </button>
          <button type="button" onClick={copy}
            className="flex items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3 text-xs font-bold text-white hover:bg-emerald-500">
            <Copy className="h-3 w-3" /> 複製代碼
          </button>
        </div>
      </div>
    </div>
  );
}
