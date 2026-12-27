import type { StockItem, StockStatus } from "@/lib/stock";

export interface Station {
  id: string;
  name: string;
  description: string;
  category: string;
  /** 沒有設定座標時為 null，不會畫在地圖上 */
  location: { latitude: number; longitude: number } | null;
  inventory: StockItem[];
  quantity: number;
  status: StockStatus;
  updatedAt: number | null;
}
