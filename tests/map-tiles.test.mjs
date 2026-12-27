// 地圖底圖設定：一定要標示出處，換供應商只需要改環境變數
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveTiles } from "../src/lib/mapTiles.ts";

const CUSTOM = "https://tiles.example.com/{z}/{x}/{y}.png?key=demo";

test("沒有設定時使用 OpenStreetMap 並標示出處", () => {
  for (const tiles of [resolveTiles(), resolveTiles("", ""), resolveTiles("  ")]) {
    assert.equal(tiles.url, "https://tile.openstreetmap.org/{z}/{x}/{y}.png");
    assert.match(tiles.attribution, /openstreetmap\.org\/copyright.*OpenStreetMap/);
  }
});

test("設定後改用指定的供應商與出處", () => {
  assert.deepEqual(resolveTiles(CUSTOM, "© 供應商 © OpenStreetMap"), {
    url: CUSTOM, attribution: "© 供應商 © OpenStreetMap", darken: false,
  });
});

test("換了供應商但忘記填出處時，仍標示 OpenStreetMap", () => {
  assert.match(resolveTiles(CUSTOM).attribution, /OpenStreetMap/);
});

test("網址格式錯誤時退回 OpenStreetMap，不會顯示空白地圖", (t) => {
  t.mock.method(console, "error", () => {});
  for (const bad of ["https://tiles.example.com/map.png", "http://tiles.example.com/{z}/{x}/{y}.png", "abc"]) {
    assert.equal(resolveTiles(bad, "x").url, "https://tile.openstreetmap.org/{z}/{x}/{y}.png");
    assert.match(resolveTiles(bad, "x").attribution, /OpenStreetMap/);
  }
});
