"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { MapContainer, Marker, Popup, TileLayer, useMap, useMapEvents } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { resolveTiles } from "@/lib/mapTiles";
import { STATUS_LABEL } from "@/lib/stock";
import type { StockStatus } from "@/lib/stock";
import type { Station } from "@/types/station";

// NEXT_PUBLIC_ 變數要寫出完整名稱，建置時才會被代入
const TILES = resolveTiles(process.env.NEXT_PUBLIC_MAP_TILE_URL, process.env.NEXT_PUBLIC_MAP_TILE_ATTRIBUTION);

const PIN_COLOR: Record<StockStatus, string> = { STABLE: "#10b981", WARNING: "#f59e0b", CRITICAL: "#ef4444" };

// 圖釘直接畫成 SVG，不依賴外部圖片
const pin = (status: StockStatus, selected: boolean) =>
  L.divIcon({
    className: "",
    iconSize: [28, 40],
    iconAnchor: [14, 40],
    popupAnchor: [0, -36],
    html: `<svg viewBox="0 0 28 40" width="28" height="40"><path d="M14 0C6 0 0 6 0 14c0 10 14 26 14 26s14-16 14-26C28 6 22 0 14 0z" fill="${PIN_COLOR[status]}" stroke="${selected ? "#fff" : "#0b1220"}" stroke-width="2"/><circle cx="14" cy="14" r="5" fill="#fff"/></svg>`,
  });

export type LocatedStation = Station & { location: NonNullable<Station["location"]> };
export type NewStation = { name: string; description: string; lat: number; lng: number };

export interface MapProps {
  stations: LocatedStation[];
  selectedId?: string;
  onMarkerClick: (id: string) => void;
  /** 沒有新增權限時不傳，點地圖就不會跳出表單 */
  onAddStation?: (station: NewStation) => void;
}

function AddStationPopup({ onAddStation }: { onAddStation: (station: NewStation) => void }) {
  const [position, setPosition] = useState<L.LatLng | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  useMapEvents({ click: (e) => setPosition(e.latlng) });
  if (!position) return null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    onAddStation({ name: name.trim(), description: description.trim(), lat: position.lat, lng: position.lng });
    setPosition(null);
    setName("");
    setDescription("");
  };

  return (
    <Popup position={position} eventHandlers={{ remove: () => setPosition(null) }}>
      <form onSubmit={submit} className="flex min-w-[220px] flex-col gap-3 rounded-lg bg-slate-900 p-3 text-white">
        <h3 className="text-sm font-bold text-emerald-400">新增據點</h3>
        <label className="text-xs text-slate-400">
          據點名稱
          <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80}
            className="mt-1 w-full rounded border border-white/10 bg-slate-800 p-2 text-white" />
        </label>
        <label className="text-xs text-slate-400">
          位置說明
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200}
            className="mt-1 h-16 w-full rounded border border-white/10 bg-slate-800 p-2 text-white" />
        </label>
        <button type="submit" className="rounded bg-emerald-600 py-2 text-xs font-bold text-white hover:bg-emerald-500">新增</button>
      </form>
    </Popup>
  );
}

function FlyToSelected({ target }: { target?: LocatedStation["location"] }) {
  const map = useMap();
  const lat = target?.latitude;
  const lng = target?.longitude;
  useEffect(() => {
    if (lat !== undefined && lng !== undefined) map.flyTo([lat, lng], map.getZoom());
  }, [map, lat, lng]);
  return null;
}

export default function MapComponent({ stations, selectedId, onAddStation, onMarkerClick }: MapProps) {
  return (
    <MapContainer center={[25.0433, 121.5348]} zoom={15} className="h-full w-full" zoomControl={false}>
      <TileLayer url={TILES.url} attribution={TILES.attribution} className={TILES.darken ? "map-tiles-dark" : ""} />
      {onAddStation && <AddStationPopup onAddStation={onAddStation} />}
      <FlyToSelected target={stations.find((station) => station.id === selectedId)?.location} />
      {stations.map((station) => (
        <Marker
          key={station.id}
          position={[station.location.latitude, station.location.longitude]}
          icon={pin(station.status, station.id === selectedId)}
          eventHandlers={{ click: () => onMarkerClick(station.id) }}
        >
          <Popup>
            <div className="text-sm font-bold text-slate-800">
              {station.name}
              <div className="mt-1 text-xs font-normal text-slate-600">
                {STATUS_LABEL[station.status]}，共 {station.quantity} 個容器
                {station.description && <><br />{station.description}</>}
              </div>
            </div>
          </Popup>
        </Marker>
      ))}
    </MapContainer>
  );
}
