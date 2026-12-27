import { useEffect, useState } from "react";
import { collection, onSnapshot, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import type { LoanStatus } from "@/lib/returns";
import type { StockItem } from "@/lib/stock";

export type Loan = {
  id: string;
  status: LoanStatus;
  /** 歸還後是實際歸還的據點與數量，歸還前是領取時的 */
  stationId: string;
  stationName: string;
  items: StockItem[];
  redeemedAt: number;
};

/** 已領取但還沒回到庫存的紀錄，最早領取的在前。給 uid 就只看自己還沒歸還的，不給則需要據點人員權限 */
export function useLoans(uid?: string) {
  const [loans, setLoans] = useState<Loan[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const requests = collection(db, "requests");
    return onSnapshot(
      uid
        ? query(requests, where("uid", "==", uid), where("status", "==", "REDEEMED"))
        : query(requests, where("status", "in", ["REDEEMED", "RETURNED", "WASHING"])),
      (snapshot) => {
        const next = snapshot.docs.map((entry): Loan => {
          const data = entry.data();
          return {
            id: entry.id,
            status: data.status,
            stationId: data.returnStationId ?? data.stationId,
            stationName: data.returnStationName ?? data.stationName,
            items: data.returnedItems ?? data.items,
            redeemedAt: data.redeemedAt?.toMillis?.() ?? Date.now(),
          };
        });
        setLoans(next.sort((a, b) => a.redeemedAt - b.redeemedAt));
        setError("");
      },
      () => setError("無法讀取借用紀錄，請檢查網路或重新登入")
    );
  }, [uid]);

  return { loans, error };
}
