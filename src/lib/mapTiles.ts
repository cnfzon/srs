// 地圖底圖的來源。要換供應商只改環境變數，不用改程式。

const OSM_TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const OSM_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

export type TileSource = { url: string; attribution: string; darken: boolean };

/** 沒有設定或設定錯誤時使用 OpenStreetMap。授權要求標示出處，所以出處不會是空的 */
export function resolveTiles(customUrl?: string, customAttribution?: string): TileSource {
  const url = customUrl?.trim();
  const usable = !!url && url.startsWith("https://") && ["{z}", "{x}", "{y}"].every((part) => url.includes(part));
  if (url && !usable) console.error("NEXT_PUBLIC_MAP_TILE_URL 格式不正確，改用 OpenStreetMap");
  if (!usable) return { url: OSM_TILE_URL, attribution: OSM_ATTRIBUTION, darken: true };
  // 多數供應商的資料也來自 OpenStreetMap，沒填出處時至少標示它
  return { url, attribution: customAttribution?.trim() || OSM_ATTRIBUTION, darken: false };
}
