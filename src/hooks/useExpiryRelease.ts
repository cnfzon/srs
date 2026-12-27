import { useEffect } from "react";
import { callApi } from "@/lib/api";

/** 頁面開著時，每分鐘請伺服器釋放過期預約。建立與核銷預約時伺服器也會自己檢查 */
export function useExpiryRelease() {
  useEffect(() => {
    const release = () => callApi("/api/reservations/release-expired").catch(() => {});
    release();
    const timer = setInterval(release, 60_000);
    return () => clearInterval(timer);
  }, []);
}
