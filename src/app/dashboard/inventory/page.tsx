"use client";

import { useState } from "react";
import {
  AlertCircle,
  Droplets,
  Loader2,
  MinusCircle,
  PackageOpen,
  Plus,
  PlusCircle,
  Recycle,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { addDoc, collection, deleteDoc, doc, GeoPoint, runTransaction, serverTimestamp } from "firebase/firestore";
import { InventoryCard } from "@/components/inventory/InventoryCard";
import { StatPanel } from "@/components/inventory/StatPanel";
import { useExpiryRelease } from "@/hooks/useExpiryRelease";
import { useSession } from "@/hooks/useSession";
import { useStations } from "@/hooks/useStations";
import { db } from "@/lib/firebase";
import { summarize } from "@/lib/stock";
import type { StockItem } from "@/lib/stock";
import type { Station } from "@/types/station";

type StationForm = { name: string; category: string; lat: string; lng: string; inventory: StockItem[] };
const EMPTY_FORM: StationForm = { name: "", category: "循環飲料杯", lat: "", lng: "", inventory: [] };

/** 回傳錯誤訊息；沒問題時回傳空字串 */
function validate(form: StationForm): string {
  if (!form.name.trim()) return "請填寫據點名稱";
  const names = form.inventory.map((item) => item.name.trim());
  if (names.some((name) => !name)) return "每個品項都要有名稱";
  if (new Set(names).size !== names.length) return "品項名稱不能重複";
  if ((form.lat.trim() === "") !== (form.lng.trim() === "")) return "緯度與經度要一起填寫";
  if (form.lat.trim() && !(Math.abs(Number(form.lat)) <= 90 && Math.abs(Number(form.lng)) <= 180)) return "座標超出範圍";
  return "";
}

export default function InventoryDashboardPage() {
  const { isStaff } = useSession();
  const { stations, loading, error: loadError } = useStations();
  const [editing, setEditing] = useState<Station | "new" | null>(null);
  const [formData, setFormData] = useState<StationForm>(EMPTY_FORM);
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  useExpiryRelease();

  const totalQuantity = summarize(formData.inventory).quantity;
  const count = (status: Station["status"]) => stations.filter((station) => station.status === status).length;

  const open = (target: Station | "new") => {
    setFormError("");
    setEditing(target);
    setFormData(
      target === "new"
        ? EMPTY_FORM
        : {
            name: target.name,
            category: target.category || EMPTY_FORM.category,
            lat: target.location ? String(target.location.latitude) : "",
            lng: target.location ? String(target.location.longitude) : "",
            inventory: target.inventory,
          }
    );
  };
  const closeModal = () => setEditing(null);

  const updateSubItem = (index: number, change: Partial<StockItem>) =>
    setFormData((prev) => ({
      ...prev,
      inventory: prev.inventory.map((item, i) => (i === index ? { ...item, ...change } : item)),
    }));

  const removeSubItem = (index: number) =>
    setFormData((prev) => ({ ...prev, inventory: prev.inventory.filter((_, i) => i !== index) }));

  const handleSave = async () => {
    const problem = validate(formData);
    if (problem) return setFormError(problem);
    setSaving(true);
    setFormError("");
    try {
      const inventory = formData.inventory.map((item) => ({ ...item, name: item.name.trim() }));
      const payload = {
        name: formData.name.trim(),
        category: formData.category,
        inventory,
        ...summarize(inventory),
        ...(formData.lat.trim() ? { location: new GeoPoint(Number(formData.lat), Number(formData.lng)) } : {}),
        updatedAt: serverTimestamp(),
      };
      if (editing === "new") {
        await addDoc(collection(db, "stations"), { ...payload, createdAt: serverTimestamp() });
      } else if (editing) {
        const stationRef = doc(db, "stations", editing.id);
        const before = JSON.stringify(editing.inventory.map(({ name, quantity }) => [name, quantity]));
        await runTransaction(db, async (tx) => {
          const current = await tx.get(stationRef);
          const latest: StockItem[] = current.get("inventory") ?? [];
          // 編輯途中若有人預約，直接存檔會蓋掉扣庫存的結果
          if (JSON.stringify(latest.map(({ name, quantity }) => [name, quantity])) !== before) {
            throw new Error("STALE");
          }
          tx.update(stationRef, payload);
        });
      }
      closeModal();
    } catch (cause) {
      setFormError(
        cause instanceof Error && cause.message === "STALE"
          ? "編輯期間庫存已被預約或修改，請關閉後重新開啟再編輯"
          : "儲存失敗，請檢查網路或權限"
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm("確定要刪除這個據點嗎？")) return;
    try {
      await deleteDoc(doc(db, "stations", id));
      closeModal();
    } catch {
      setFormError("刪除失敗，請檢查網路或權限");
    }
  };

  return (
    <div className="w-full rounded-3xl bg-[#020617] p-4 md:p-12 space-y-12 text-slate-200">
      
      <div className="flex justify-between items-center">
        <div className="space-y-3">
          <h1 className="text-4xl font-black text-white flex items-center gap-4 tracking-tighter">
            <Recycle className="h-10 w-10 text-emerald-500" />
            循環容器庫存
          </h1>
          <p className="text-slate-400">各據點目前可借用的循環容器，資料有變動時會自動更新</p>
        </div>
        {isStaff && (
        <button onClick={() => open("new")} className="bg-blue-600 hover:bg-blue-500 px-6 py-3.5 rounded-2xl font-bold flex items-center gap-2 transition-all shadow-xl shadow-blue-900/40">
          <Plus className="h-5 w-5" /> 新增據點
        </button>
        )}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-8">
        <section className="xl:col-span-8 rounded-[3rem] border border-white/10 bg-slate-900/40 p-8 backdrop-blur-3xl shadow-2xl relative overflow-hidden">
          <div className="relative z-10">
            <h2 className="text-2xl font-black text-white flex items-center gap-3">
              <Droplets className="h-6 w-6 text-blue-400" /> 據點庫存狀態（據點數）
            </h2>
            <div className="grid grid-cols-3 gap-6 mt-8">
              <div className="bg-emerald-500/5 border border-emerald-500/20 p-8 rounded-[2rem] text-center transition-all hover:bg-emerald-500/10">
                <p className="text-[10px] font-bold text-emerald-500 uppercase mb-2">庫存充足</p>
                <p className="text-5xl font-black text-white">{count("STABLE")}</p>
              </div>
              <div className="bg-amber-500/5 border border-amber-500/20 p-8 rounded-[2rem] text-center transition-all hover:bg-amber-500/10">
                <p className="text-[10px] font-bold text-amber-500 uppercase mb-2">庫存偏低</p>
                <p className="text-5xl font-black text-white">{count("WARNING")}</p>
              </div>
              <div className="bg-red-500/5 border border-red-500/20 p-8 rounded-[2rem] text-center transition-all hover:bg-red-500/10">
                <p className="text-[10px] font-bold text-red-500 uppercase mb-2">目前缺貨</p>
                <p className="text-5xl font-black text-white">{count("CRITICAL")}</p>
              </div>
            </div>
          </div>
        </section>
        <aside className="xl:col-span-4">
          <StatPanel stations={stations} />
        </aside>
      </div>

      {loadError && <p role="alert" className="font-bold text-red-400">{loadError}</p>}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-8 pb-32">
        {loading ? (
          <p className="text-slate-500 font-bold animate-pulse text-center w-full col-span-full">正在讀取據點資料...</p>
        ) : stations.length === 0 ? (
          <p className="text-slate-500 col-span-full">目前還沒有據點。</p>
        ) : (
          stations.map((station) => (
            <InventoryCard key={station.id} station={station} onEdit={isStaff ? open : undefined} />
          ))
        )}
      </div>

      {/* 側邊管理面板 */}
      {editing && (
        <div className="fixed inset-0 z-[100] flex justify-end p-6 pointer-events-none">
          <div className="absolute inset-0 pointer-events-auto" onClick={closeModal} />
          
          <div className="relative w-full max-w-lg pointer-events-auto overflow-hidden rounded-[3.5rem] border border-white/10 bg-[#0b1220]/95 backdrop-blur-3xl shadow-2xl animate-in slide-in-from-right duration-300">
            <div className="p-10 h-full flex flex-col">
              <div className="flex items-center justify-between mb-8">
                <div className="flex items-center gap-4">
                  <div className="bg-emerald-600/20 p-3 rounded-2xl border border-emerald-500/30 text-emerald-400">
                    <Recycle className="h-6 w-6" />
                  </div>
                  <h2 className="text-2xl font-black text-white">{editing === "new" ? "新增據點" : "編輯據點"}</h2>
                </div>
                <button onClick={closeModal} aria-label="關閉" className="p-2 hover:bg-white/10 text-slate-400 rounded-xl transition-colors">
                  <X className="h-6 w-6" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto pr-2 space-y-8 custom-scrollbar">
                <div className="space-y-4">
                  <div className="space-y-2">
                    <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest ml-1">據點名稱</label>
                    <input 
                      aria-label="據點名稱"
                      value={formData.name}
                      onChange={(e) => setFormData({...formData, name: e.target.value})}
                      className="w-full rounded-2xl bg-white/5 border border-white/10 p-4 text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <label className="text-[10px] font-black text-blue-400 uppercase tracking-widest ml-1">容器總數</label>
                      <div className="w-full bg-blue-500/10 border border-blue-500/20 p-4 rounded-2xl text-2xl font-black text-blue-400 text-center">
                        {totalQuantity}
                      </div>
                    </div>
                    <div className="space-y-2">
                      <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest ml-1">容器類別</label>
                      <select 
                        value={formData.category}
                        onChange={(e) => setFormData({...formData, category: e.target.value})}
                        className="w-full rounded-2xl bg-slate-900 border border-white/10 p-4 text-white outline-none"
                      >
                        <option className="bg-[#0b1220]">循環飲料杯</option>
                        <option className="bg-[#0b1220]">循環餐盒</option>
                        <option className="bg-[#0b1220]">外送保溫袋</option>
                        <option className="bg-[#0b1220]">循環餐具組</option>
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    {(["lat", "lng"] as const).map((field) => (
                      <label key={field} className="space-y-2 text-[10px] font-black text-slate-500 tracking-widest">
                        {field === "lat" ? "緯度（選填）" : "經度（選填）"}
                        <input
                          inputMode="decimal"
                          value={formData[field]}
                          onChange={(e) => setFormData({ ...formData, [field]: e.target.value })}
                          className="w-full rounded-2xl bg-white/5 border border-white/10 p-4 text-sm font-mono text-white outline-none focus:ring-2 focus:ring-emerald-500"
                        />
                      </label>
                    ))}
                  </div>
                </div>

                <div className="space-y-4">
                  <div className="flex items-center justify-between border-b border-white/5 pb-2">
                    <label className="text-[11px] font-black text-emerald-400 uppercase tracking-widest flex items-center gap-2">
                      <PackageOpen className="h-4 w-4" /> 容器品項
                    </label>
                    <button 
                      onClick={() => setFormData(p => ({...p, inventory: [...p.inventory, {name: "", quantity: 0, unit: "個"}]}))}
                      className="text-[10px] font-bold bg-emerald-600 px-4 py-2 rounded-full text-white hover:bg-emerald-500 shadow-lg shadow-emerald-900/20 transition-all"
                    >
                      + 新增品項
                    </button>
                  </div>
                  
                  <div className="space-y-4">
                    {formData.inventory.map((subItem, index) => (
                      <div key={index} className="group flex flex-col gap-3 p-5 rounded-[2rem] bg-white/5 border border-white/5 hover:border-emerald-500/30 transition-all">
                        <div className="flex items-center justify-between">
                          <input 
                            value={subItem.name}
                            onChange={(e) => updateSubItem(index, { name: e.target.value })}
                            className="bg-transparent border-none outline-none text-sm font-bold text-slate-200 placeholder:text-slate-600"
                            placeholder="品項名稱（例如：循環杯 500ml）"
                          />
                          <button onClick={() => removeSubItem(index)} aria-label="刪除品項" className="p-2 text-slate-600 hover:text-red-500 transition-colors">
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                        
                        <div className="flex items-center gap-4">
                          <div className="flex items-center gap-2 bg-black/40 rounded-xl px-3 py-1.5 border border-white/10">
                            <button onClick={() => updateSubItem(index, { quantity: Math.max(0, subItem.quantity - 1) })}>
                              <MinusCircle className="h-4 w-4 text-slate-500 hover:text-red-400" />
                            </button>
                            <input 
                              type="number"
                              value={subItem.quantity}
                              onChange={(e) => updateSubItem(index, { quantity: Math.max(0, parseInt(e.target.value) || 0) })}
                              className="w-10 bg-transparent text-center text-xs font-mono font-bold text-emerald-400 outline-none"
                            />
                            <button onClick={() => updateSubItem(index, { quantity: subItem.quantity + 1 })}>
                              <PlusCircle className="h-4 w-4 text-slate-500 hover:text-emerald-400" />
                            </button>
                          </div>
                          
                          <div className="flex-1 flex items-center gap-2 bg-white/5 rounded-xl px-3 py-2 border border-white/5">
                            <span className="text-[10px] font-black text-slate-600 uppercase tracking-widest">單位:</span>
                            <input 
                              value={subItem.unit || ""}
                              onChange={(e) => updateSubItem(index, { unit: e.target.value })}
                              className="flex-1 bg-transparent text-xs font-bold text-slate-300 outline-none"
                              placeholder="個 / 組"
                            />
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {formError && (
                <p role="alert" className="mt-4 flex items-center gap-2 text-sm font-bold text-red-400">
                  <AlertCircle className="h-4 w-4 shrink-0" /> {formError}
                </p>
              )}
              <div className="pt-8 border-t border-white/5 flex gap-4">
                {editing !== "new" && (
                  <button onClick={() => handleDelete(editing.id)} aria-label="刪除據點" className="p-5 rounded-3xl bg-red-500/10 border border-red-500/20 text-red-500 hover:bg-red-500 transition-all">
                    <Trash2 className="h-6 w-6" />
                  </button>
                )}
                <button 
                  onClick={handleSave}
                  disabled={saving}
                  className="flex-1 flex items-center justify-center gap-3 rounded-3xl bg-emerald-600 py-5 font-bold text-white hover:bg-emerald-500 shadow-xl shadow-emerald-900/40 transition-all active:scale-95"
                >
                  {saving ? <Loader2 className="h-5 w-5 animate-spin" /> : <Save className="h-5 w-5" />} 儲存
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
