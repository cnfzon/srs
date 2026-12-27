import { useEffect, useState } from "react";
import { collection, onSnapshot } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { summarize } from "@/lib/stock";
import type { StockItem } from "@/lib/stock";
import type { Station } from "@/types/station";

/** 所有據點，最近更新的在前。總數與狀態一律由品項重新計算，不採用文件裡可能過時的值 */
export function useStations() {
  const [stations, setStations] = useState<Station[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(
    () =>
      onSnapshot(
        collection(db, "stations"),
        (snapshot) => {
          const next = snapshot.docs.map((entry): Station => {
            const data = entry.data();
            const inventory: StockItem[] = Array.isArray(data.inventory) ? data.inventory : [];
            return {
              id: entry.id,
              name: data.name || "未命名據點",
              description: data.description || "",
              category: data.category || "",
              location: data.location
                ? { latitude: data.location.latitude, longitude: data.location.longitude }
                : null,
              inventory,
              ...summarize(inventory),
              updatedAt: data.updatedAt?.toMillis?.() ?? null,
            };
          });
          next.sort((a, b) => (b.updatedAt ?? Infinity) - (a.updatedAt ?? Infinity) || a.name.localeCompare(b.name));
          setStations(next);
          setError("");
          setLoading(false);
        },
        () => {
          setError("無法讀取據點資料，請檢查網路或重新登入");
          setLoading(false);
        }
      ),
    []
  );

  return { stations, loading, error };
}
