"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { Search, Navigation, Recycle, Loader2, Info, MapPin } from "lucide-react";
import { StatusBadge } from "@/components/ui/StatusBadge";
import type { LocatedStation, MapProps, NewStation } from "@/components/MapComponent";
import { useSession } from "@/hooks/useSession";
import { useStations } from "@/hooks/useStations";
import { db } from "@/lib/firebase";
import { summarize } from "@/lib/stock";
import { collection, addDoc, GeoPoint, serverTimestamp } from "firebase/firestore";

// 動態載入地圖組件以避免 SSR 問題
const MapComponent = dynamic<MapProps>(
  () => import("@/components/MapComponent"),
  { 
    ssr: false, 
    loading: () => (
      <div className="h-full w-full bg-[#0b1220] flex items-center justify-center">
        <Loader2 className="h-8 w-8 text-emerald-500 animate-spin" />
      </div>
    ) 
  }
);

export default function ResourceMapPage() {
  const { isStaff } = useSession();
  const { stations, loading, error } = useStations();
  const [pickedId, setPickedId] = useState<string | undefined>(undefined);
  const [searchQuery, setSearchQuery] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [addError, setAddError] = useState("");

  const located = stations.filter((s): s is LocatedStation => s.location !== null);
  // 還沒點選時，先看第一個有座標的據點
  const selectedStationId = pickedId ?? located[0]?.id;
  const currentStation = stations.find((s) => s.id === selectedStationId);
  const keyword = searchQuery.trim().toLowerCase();
  const filteredStations = stations.filter(
    (s) => s.name.toLowerCase().includes(keyword) || s.description.toLowerCase().includes(keyword)
  );

  const handleAddStation = async (station: NewStation) => {
    setIsSubmitting(true);
    setAddError("");
    try {
      const inventory = [
        { name: "循環杯", quantity: 0, unit: "個" },
        { name: "循環餐盒", quantity: 0, unit: "個" },
      ];
      const created = await addDoc(collection(db, "stations"), {
        name: station.name,
        description: station.description,
        location: new GeoPoint(station.lat, station.lng),
        category: "循環容器據點",
        inventory,
        ...summarize(inventory),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setPickedId(created.id);
    } catch {
      setAddError("新增據點失敗，請檢查網路或權限");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 h-[calc(100vh-120px)] min-h-[600px]">
      {/* 左側：據點列表控制面板 */}
      <aside className="xl:col-span-4 flex flex-col gap-6 overflow-hidden">
        <div className="bg-slate-900/40 backdrop-blur-xl border border-white/10 p-6 rounded-[2.5rem] flex flex-col gap-6 overflow-hidden shadow-2xl">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-xl font-black text-white flex items-center gap-2">
                <Recycle className="h-5 w-5 text-emerald-400" /> 循環容器據點
              </h3>
            </div>
            <div className="bg-emerald-500/10 border border-emerald-500/20 px-3 py-1 rounded-full">
              <span className="text-xs font-bold text-emerald-400">共 {stations.length} 個</span>
            </div>
          </div>

          <div className="relative group">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-500 group-focus-within:text-emerald-400 transition-colors" />
            <input 
              type="text"
              placeholder="搜尋據點名稱或位置說明..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-black/20 border border-white/5 rounded-2xl py-3 pl-11 pr-4 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 transition-all"
            />
          </div>

          <div className="flex-1 overflow-y-auto pr-2 space-y-3 custom-scrollbar">
            {loading ? (
              <div className="h-24 animate-pulse bg-white/5 rounded-3xl" />
            ) : filteredStations.map((station) => (
              <button
                key={station.id}
                onClick={() => setPickedId(station.id)}
                className={`w-full text-left p-4 rounded-3xl transition-all duration-300 border ${
                  selectedStationId === station.id 
                    ? "bg-emerald-600 border-emerald-400 shadow-lg shadow-emerald-900/20" 
                    : "bg-white/5 border-white/5 hover:bg-white/10"
                }`}
              >
                <div className="flex justify-between items-start mb-2">
                  <h4 className="font-bold text-white">{station.name}</h4>
                  <StatusBadge status={station.status} />
                </div>
                <div className="flex items-center gap-2">
                  <Navigation className="h-3 w-3 text-slate-400" />
                  <span className="text-[10px] font-mono text-slate-400">
                    {station.location
                      ? `${station.location.latitude.toFixed(4)}, ${station.location.longitude.toFixed(4)}`
                      : "尚未設定座標，不會顯示在地圖上"}
                  </span>
                </div>
              </button>
            ))}
          </div>

          <div className="bg-emerald-500/5 border border-emerald-500/10 p-4 rounded-2xl">
            <div className="flex items-center gap-2 mb-1">
              <Info className="h-4 w-4 text-emerald-400" />
              <p className="text-[10px] text-emerald-400 font-bold uppercase">使用說明</p>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              {isStaff ? "點選左側據點可移動地圖；點地圖任意位置可新增據點。" : "點選左側據點可移動地圖。要領取容器請到「預約領取」。"}
            </p>
            {(error || addError) && <p role="alert" className="mt-2 text-xs font-bold text-red-400">{error || addError}</p>}
          </div>
        </div>
      </aside>

      {/* 右側：地圖區域 */}
      <section className="xl:col-span-8 relative rounded-[2.5rem] border border-white/10 bg-slate-900/40 p-2 overflow-hidden backdrop-blur-xl shadow-2xl">
        <div className="absolute top-6 left-6 z-[500] pointer-events-none">
          <div className="bg-slate-900/80 backdrop-blur-md border border-white/10 p-3 rounded-2xl shadow-xl flex items-center gap-3">
            <div className="p-2 bg-emerald-500/20 rounded-xl">
              <MapPin className="h-4 w-4 text-emerald-400" />
            </div>
            <div>
              <p className="text-[10px] font-bold text-emerald-400 uppercase tracking-widest">目前據點</p>
              <h2 className="text-lg font-black text-white">{currentStation?.name || "未選取據點"}</h2>
            </div>
          </div>
        </div>

        <div className="h-full w-full rounded-[2rem] overflow-hidden border border-white/5">
          <MapComponent 
            stations={located}
            selectedId={selectedStationId}
            onMarkerClick={setPickedId}
            onAddStation={isStaff ? handleAddStation : undefined}
          />
        </div>
        
        {isSubmitting && (
          <div className="absolute inset-0 z-[1000] bg-black/40 backdrop-blur-sm flex items-center justify-center">
            <div className="bg-slate-900 border border-white/10 p-6 rounded-3xl flex flex-col items-center gap-4 shadow-2xl">
              <Loader2 className="h-8 w-8 text-emerald-500 animate-spin" />
              <p className="text-sm font-bold text-white tracking-widest">正在新增據點...</p>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
