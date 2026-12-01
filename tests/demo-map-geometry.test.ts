import { describe, expect, it } from "vitest";

import {
  bboxScreenRects,
  fitZoomForExtent,
  isExtentVisible,
  lonLatToScreen,
  lonSpanDegrees,
  markerNumberVisibility,
  worldCopyXs,
  worldSizePx,
  type MapView,
} from "../demo/map-geometry.ts";

/**
 * Atlas デモの日付変更線跨ぎ bbox 描画の是正。
 *
 * 本ファイルは「算術そのもの」を守る層 1 である。
 * DOM も `@c4h/atlas` も参照しない純関数だけを対象とする。
 */

/** 観測に使う視野。デモの実寸（`MAP_WIDTH` 720 / `MAP_HEIGHT` 460）に合わせる。 */
function viewAt(center: [number, number], zoom: number): MapView {
  return { center, zoom, width: 720, height: 460 };
}

/** 浮動小数の比較。許容差 1e-9 を全ケースで共通に使う。 */
function expectClose(actual: number, expected: number): void {
  expect(Math.abs(actual - expected)).toBeLessThan(1e-9);
}

describe("lonSpanDegrees は経度幅を巡回で測る", () => {
  it("(a) west < east では east - west を返す", () => {
    expectClose(lonSpanDegrees(122, 154), 32);
    expectClose(lonSpanDegrees(-125, -66), 59);
  });

  it("(b) west > east（日付変更線跨ぎ）では east + 360 - west を返す", () => {
    // EPSG:3832 の実 bbox。補集合の 166.69 ではないことが本タスクの中心である。
    expectClose(lonSpanDegrees(98.69, -68), 193.31);
    expect(lonSpanDegrees(98.69, -68)).toBeGreaterThan(180);
  });

  it("(c) west === east では 0 を返す", () => {
    expect(lonSpanDegrees(0, 0)).toBe(0);
    expect(lonSpanDegrees(180, 180)).toBe(0);
  });

  it("(d) (-180, 180) では 360 を返す（剰余で書くと 0 になる誤り）", () => {
    expect(lonSpanDegrees(-180, 180)).toBe(360);
  });
});

describe("bboxScreenRects は跨ぎ bbox を巡回幅で描く", () => {
  it("EPSG:3832 の実 bbox で幅が 193.31/360 になり、補集合の 166.69/360 にならない", () => {
    const bbox = { west: 98.69, south: -60, east: -68, north: 66.67 };
    const view = viewAt([-170, 0], 5);
    const rects = bboxScreenRects(bbox, view);

    expect(rects.length).toBeGreaterThanOrEqual(1);

    const expected = (193.31 / 360) * worldSizePx(5);
    const complement = (166.69 / 360) * worldSizePx(5);
    // 和が 360.00° になる 2 値であり、取り違えると補集合が描かれる（2 つの値の和が 360° になる）。
    expectClose(expected + complement, worldSizePx(5));

    for (const rect of rects) {
      expectClose(rect.width, expected);
      expect(Math.abs(rect.width - complement)).toBeGreaterThan(1e-9);
    }
  });
});

describe("非跨ぎ bbox は是正前と同じ結果になる（回帰）", () => {
  it("デモの Japan bounds で x と width が旧実装と一致する", () => {
    const bbox = { west: 122, south: 20, east: 154, north: 46 };
    const view = viewAt([137.5, 36.5], 5);
    const rects = bboxScreenRects(bbox, view);

    expect(rects).toHaveLength(1);
    expectClose(rects[0]!.x, lonLatToScreen([122, 46], view)[0]);
    expectClose(rects[0]!.width, (32 / 360) * worldSizePx(5));
  });
});

describe("極端例（幅 359.98° の bbox）が 1px の線にならない", () => {
  it("EPSG:8858 の bbox（west 90.01 / east 89.99）で幅が 359.98/360 になる", () => {
    const bbox = { west: 90.01, south: -90, east: 89.99, north: 90 };
    const view = viewAt([0, 0], 4);
    const rects = bboxScreenRects(bbox, view);

    expect(rects.length).toBeGreaterThanOrEqual(1);
    for (const rect of rects) {
      expectClose(rect.width, (359.98 / 360) * worldSizePx(4));
      expect(rect.width).toBeGreaterThan(1);
    }
  });
});

describe("worldCopyXs は視野に掛かる世界コピーだけを昇順で返す", () => {
  const view = viewAt([0, 0], 2); // worldSizePx = 1024（デモの下限 zoom）

  it("(a) 視野に掛かるコピーだけを返す — 右端でちょうど接する場合は含む", () => {
    expect(worldCopyXs(720, 0, view)).toEqual([720]);
    expect(worldCopyXs(721, 0, view)).toEqual([]);
  });

  it("(a) 左端でちょうど接する場合も含む", () => {
    expect(worldCopyXs(-100, 100, view)).toEqual([-100]);
    expect(worldCopyXs(-101, 100, view)).toEqual([]);
  });

  it("(a) 視野外のコピーは、世界幅ぶん平行移動した位置で拾われる", () => {
    // x = -1024 は視野外だが、+1 コピー（x = 0）が視野に掛かる。
    expect(worldCopyXs(-1024, 0, view)).toEqual([0]);
  });

  it("(a) bleedPx を与えると、その分だけ判定域が広がる", () => {
    expect(worldCopyXs(760, 0, view)).toEqual([]);
    expect(worldCopyXs(760, 0, view, 48)).toEqual([760]);
  });

  it("(b) 返り値は昇順である", () => {
    for (let zoom = 2; zoom <= 12; zoom += 1) {
      const v = viewAt([0, 0], zoom);
      const w = worldSizePx(zoom);
      for (const x of [-2 * w, -w, -w / 3, 0, 360, w / 2, w, 2 * w]) {
        const xs = worldCopyXs(x, w / 2, v, 48);
        for (let i = 1; i < xs.length; i += 1) {
          expect(xs[i]!).toBeGreaterThan(xs[i - 1]!);
        }
      }
    }
  });

  it("(c) zoom 2..12・view.width 720・width <= worldSizePx の全域で件数が 2 以下（上限の確認）", () => {
    for (let zoom = 2; zoom <= 12; zoom += 1) {
      const v = viewAt([0, 0], zoom);
      const w = worldSizePx(zoom);
      for (const width of [0, 1, w / 4, w / 2, w]) {
        for (const bleedPx of [0, 48]) {
          // 世界幅 1 周ぶんを 37 分割して走査する（境界だけでなく内部も踏む）。
          for (let i = 0; i <= 36; i += 1) {
            const x = -w + (2 * w * i) / 36;
            expect(worldCopyXs(x, width, v, bleedPx).length).toBeLessThanOrEqual(2);
          }
        }
      }
    }
  });
});

describe("isExtentVisible は範囲が視野に収まるかを返す", () => {
  const japan = { west: 122, south: 20, east: 154, north: 46 };

  it("(a) 視野の内側に収まる bbox は true", () => {
    const view = viewAt([135, 35], 6);
    expect(isExtentVisible({ west: 134, south: 34, east: 136, north: 36 }, view)).toBe(true);
  });

  it("(b) 視野から一部はみ出す bbox は false", () => {
    const view = viewAt([135, 35], 6);
    expect(isExtentVisible({ west: 125, south: 25, east: 145, north: 45 }, view)).toBe(false);
  });

  it("(c) 視野の外に完全にある bbox は false", () => {
    const view = viewAt([135, 35], 6);
    expect(isExtentVisible({ west: 100, south: 30, east: 102, north: 32 }, view)).toBe(false);
  });

  it("(d) fitZoomForExtent で合わせた視野なら収まる（合わせ → 描画の往復）", () => {
    const zoom = fitZoomForExtent(japan, { width: 720, height: 460 });
    const view = viewAt([138, 33], zoom);
    expect(isExtentVisible(japan, view)).toBe(true);
  });
});

describe("fitZoomForExtent は範囲が収まる zoom を返す", () => {
  const size = { width: 720, height: 460 };

  it("(a) デモの Japan bounds では 4", () => {
    expect(fitZoomForExtent({ west: 122, south: 20, east: 154, north: 46 }, size)).toBe(4);
  });

  it("(b) デモの KYOTO 範囲では 11", () => {
    expect(fitZoomForExtent({ west: 135.6, south: 34.9, east: 135.9, north: 35.1 }, size)).toBe(11);
  });

  it("(c) 極端に小さい範囲でも上限 12 で止まる", () => {
    expect(fitZoomForExtent({ west: 135.6, south: 34.9, east: 135.601, north: 34.901 }, size)).toBe(12);
  });

  it("(d) 世界全体では下限 2 で止まる", () => {
    expect(fitZoomForExtent({ west: -180, south: -85, east: 180, north: 85 }, size)).toBe(2);
  });

  it("(e) 跨ぎ bbox は補集合ではなく巡回幅で測る", () => {
    // 幅 193.31° の跨ぎ bbox。east - west（-166.69）で測ると zoom 12 まで寄ってしまう。
    expect(fitZoomForExtent({ west: 98.69, south: -60, east: -68, north: 66.67 }, size)).toBe(2);
  });
});

describe("markerNumberVisibility は点の番号の重なりを避ける", () => {
  it("(a) 離れた点にはすべて番号を描く", () => {
    expect(markerNumberVisibility([[0, 0], [100, 0], [100, 100], [0, 100]])).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });

  it("(b) 近い点には後から来た方の番号を描かない", () => {
    // 自動の合わせで地図を引くと点が接近する。実体の丸は残し、番号だけを落とす。
    // 4 番目の点は 1 番目の点からちょうど離れているので、番号は残る。
    expect(markerNumberVisibility([[0, 0], [10, 0], [20, 0], [30, 0]])).toEqual([
      true,
      false,
      false,
      true,
    ]);
  });

  it("(c) 既に番号を描いた点からの距離だけで決まる", () => {
    // 2 番目の点は 1 番目から遠く、3 番目と近い → 2 番目は残り、3 番目だけが落ちる。
    expect(markerNumberVisibility([[0, 0], [100, 0], [110, 0]])).toEqual([true, true, false]);
  });

  it("(d) 境界（ちょうど minGapPx）は番号を描く", () => {
    expect(markerNumberVisibility([[0, 0], [28, 0]], 28)).toEqual([true, true]);
    expect(markerNumberVisibility([[0, 0], [27.9, 0]], 28)).toEqual([true, false]);
  });
});
