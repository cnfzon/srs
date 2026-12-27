// 庫存的共用規則。前端、API 與測試都用這一份，不依賴任何 Firebase 套件。

export type StockItem = { name: string; quantity: number; unit: string };
export type StockStatus = "STABLE" | "WARNING" | "CRITICAL";

/** 據點容器總數超過這個數字才算充足 */
export const STABLE_ABOVE = 50;
/** 每次預約，單一品項的數量上限 */
export const MAX_PER_ITEM = 10;
/** 預約保留時間 */
export const HOLD_MINUTES = 30;

export const STATUS_LABEL: Record<StockStatus, string> = {
  STABLE: "庫存充足",
  WARNING: "庫存偏低",
  CRITICAL: "目前缺貨",
};

/** 由品項算出據點的總數與狀態，避免各頁各自判斷 */
export function summarize(inventory: StockItem[]): { quantity: number; status: StockStatus } {
  const quantity = inventory.reduce((sum, item) => sum + item.quantity, 0);
  const status = quantity > STABLE_ABOVE ? "STABLE" : quantity > 0 ? "WARNING" : "CRITICAL";
  return { quantity, status };
}

/** 扣庫存。任何一項不足就回傳不足的品項名稱，不做部分扣除 */
export function removeStock(
  inventory: StockItem[],
  wanted: { name: string; quantity: number }[]
): { ok: true; inventory: StockItem[]; taken: StockItem[] } | { ok: false; shortOf: string } {
  const next = inventory.map((item) => ({ ...item }));
  const taken: StockItem[] = [];
  for (const { name, quantity } of wanted) {
    const item = next.find((candidate) => candidate.name === name);
    if (!item || item.quantity < quantity) return { ok: false, shortOf: name };
    item.quantity -= quantity;
    taken.push({ name, quantity, unit: item.unit });
  }
  return { ok: true, inventory: next, taken };
}

/** 還庫存。品項若已被刪除就補回一列，數量不會憑空消失 */
export function addStock(inventory: StockItem[], returned: StockItem[]): StockItem[] {
  const next = inventory.map((item) => ({ ...item }));
  for (const { name, quantity, unit } of returned) {
    const item = next.find((candidate) => candidate.name === name);
    if (item) item.quantity += quantity;
    else next.push({ name, quantity, unit });
  }
  return next;
}
