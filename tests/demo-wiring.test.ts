// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * Demo page wiring (jsdom, injected stub runtime).
 *
 * The DOM is built by reading `demo/crs-candidate-lookup.html` itself, so renamed ids in the
 * page break this test. The lookup runtime is injected, so no proj-wasm work happens here;
 * the real engine is covered by `tests/demo-presets.test.ts`.
 *
 * jsdom has no 2D canvas (`getContext` returns `null`), so the page must keep working without
 * a drawing context. Only `getBoundingClientRect` is given a size, because jsdom has no layout.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { initDemo } from "../demo/main.js";
import {
  AREA_BY_MODE,
  PRESETS,
  buildLookupOptions,
} from "../demo/presets.js";
import { fitZoomForExtent } from "../demo/map-geometry.ts";
import { version as packageVersion } from "../package.json";

const testsDir = dirname(fileURLToPath(import.meta.url));
const pageHtml = readFileSync(join(testsDir, "..", "demo", "crs-candidate-lookup.html"), "utf8");
const bodyInner = /<body[^>]*>([\s\S]*)<\/body>/i.exec(pageHtml)?.[1];

const MAP = { width: 720, height: 460 };

function mountPage(): void {
  if (bodyInner === undefined) throw new Error("cannot read <body> of crs-candidate-lookup.html");
  document.body.innerHTML = bodyInner.replace(/<script[\s\S]*?<\/script>/gi, "");
  const canvas = document.getElementById("map-canvas") as HTMLCanvasElement;
  canvas.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: MAP.width, bottom: MAP.height, ...MAP, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  canvas.setPointerCapture = () => {};
  canvas.releasePointerCapture = () => {};
}

function fakeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "EPSG:6674",
    authority: "EPSG",
    code: "6674",
    name: "JGD2011 / Japan Plane Rectangular CS VI",
    areaName: "Japan - onshore",
    deprecated: false,
    bbox: { west: 134, south: 33, east: 138, north: 37 },
    wkt2: null,
    proj4: "+proj=tmerc +lat_0=36 +lon_0=136 +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs",
    ...overrides,
  };
}

function makeRuntime(rows: ReturnType<typeof fakeRow>[] = [fakeRow()]) {
  const listProjectedCrsFromProjWasm = vi.fn(async (_options: unknown) => rows);
  return {
    listProjectedCrsFromProjWasm,
    runtime: {
      initializeProjWasmRuntime: vi.fn(async () => undefined),
      listProjectedCrsFromProjWasm,
    },
  };
}

function text(id: string): string {
  return document.getElementById(id)?.textContent ?? "";
}

function pressedButtons(): string[] {
  return [...document.querySelectorAll<HTMLButtonElement>("#preset-bar button[aria-pressed='true']")].map(
    (button) => button.dataset.preset ?? "",
  );
}

function clickPreset(presetId: string): void {
  const button = document.querySelector<HTMLButtonElement>(`[data-preset="${presetId}"]`);
  if (!button) throw new Error(`preset button ${presetId} is missing`);
  button.click();
}

async function start(runtime: ReturnType<typeof makeRuntime>["runtime"]) {
  const demo = initDemo({ runtime, doc: document });
  await demo.whenSettled();
  return demo;
}

describe("demo wiring: preset buttons", () => {
  beforeEach(() => {
    mountPage();
  });

  it("renders one button per preset with the labels from presets.js", async () => {
    const { runtime } = makeRuntime();
    await start(runtime);
    const buttons = [...document.querySelectorAll<HTMLButtonElement>("#preset-bar button")];
    expect(buttons.map((button) => button.dataset.preset)).toEqual(
      PRESETS.map((preset) => preset.id),
    );
    expect(buttons.map((button) => button.textContent)).toEqual(PRESETS.map((preset) => preset.label));
    expect(document.querySelectorAll("#preset-bar button[aria-pressed='true']")).toHaveLength(0);
  });

  for (const preset of PRESETS) {
    it(`button ${preset.id} calls the lookup once with the preset input`, async () => {
      const { runtime, listProjectedCrsFromProjWasm } = makeRuntime();
      const demo = await start(runtime);
      expect(listProjectedCrsFromProjWasm).not.toHaveBeenCalled();

      clickPreset(preset.id);
      await demo.whenSettled();

      expect(listProjectedCrsFromProjWasm).toHaveBeenCalledTimes(1);
      const options = listProjectedCrsFromProjWasm.mock.calls[0][0] as ReturnType<typeof buildLookupOptions>;
      const expected = buildLookupOptions(preset.input);
      expect(options.extent).toEqual(expected.extent);
      expect(options.area).toBe(expected.area);
      expect(options.includeCustomProjections).toBe(expected.includeCustomProjections);
      expect(options.includeDeprecated).toBe(false);
      expect(options.onshoreOnly).toBe(false);

      expect(pressedButtons()).toEqual([preset.id]);
    });
  }

  it("clears the pressed preset when a control is changed by hand", async () => {
    const { runtime, listProjectedCrsFromProjWasm } = makeRuntime();
    const demo = await start(runtime);

    clickPreset("kyoto");
    await demo.whenSettled();
    expect(pressedButtons()).toEqual(["kyoto"]);
    expect(listProjectedCrsFromProjWasm).toHaveBeenCalledTimes(1);

    const custom = document.getElementById("custom-enabled") as HTMLInputElement;
    custom.checked = false;
    custom.dispatchEvent(new Event("change", { bubbles: true }));
    await demo.whenSettled();

    expect(pressedButtons()).toEqual([]);
    expect(listProjectedCrsFromProjWasm).toHaveBeenCalledTimes(2);
    const options = listProjectedCrsFromProjWasm.mock.calls[1][0] as { includeCustomProjections?: boolean };
    expect(options.includeCustomProjections).toBe(false);
  });

  it("uses the area names of AREA_BY_MODE for the area select and for the derived area", async () => {
    const { runtime, listProjectedCrsFromProjWasm } = makeRuntime();
    const demo = await start(runtime);

    // A marker inside Japan, then the `auto` area: the demo must derive "Japan" itself.
    const canvas = document.getElementById("map-canvas") as HTMLCanvasElement;
    canvas.dispatchEvent(new MouseEvent("pointerdown", { clientX: 360, clientY: 230, bubbles: true }));
    canvas.dispatchEvent(new MouseEvent("pointerup", { clientX: 360, clientY: 230, bubbles: true }));
    await demo.whenSettled();

    const areaMode = document.getElementById("area-mode") as HTMLSelectElement;
    areaMode.value = "auto";
    areaMode.dispatchEvent(new Event("change", { bubbles: true }));
    await demo.whenSettled();

    const options = listProjectedCrsFromProjWasm.mock.calls.at(-1)?.[0] as { area?: string };
    expect(options.area).toBe(AREA_BY_MODE.japan);
  });

  it("shows the area the auto mode derived in the status line", async () => {
    const { runtime } = makeRuntime();
    const demo = await start(runtime);

    const canvas = document.getElementById("map-canvas") as HTMLCanvasElement;
    canvas.dispatchEvent(new MouseEvent("pointerdown", { clientX: 360, clientY: 230, bubbles: true }));
    canvas.dispatchEvent(new MouseEvent("pointerup", { clientX: 360, clientY: 230, bubbles: true }));
    await demo.whenSettled();

    const areaMode = document.getElementById("area-mode") as HTMLSelectElement;
    areaMode.value = "auto";
    areaMode.dispatchEvent(new Event("change", { bubbles: true }));
    await demo.whenSettled();

    expect(text("status")).toBe(`検索しました（地域: ${AREA_BY_MODE.japan}）`);
  });

  it("goes back to area: 'Japan' after pressing the no-filter button", async () => {
    const { runtime, listProjectedCrsFromProjWasm } = makeRuntime();
    const demo = await start(runtime);

    clickPreset("world");
    await demo.whenSettled();
    const withoutArea = listProjectedCrsFromProjWasm.mock.calls[0][0] as { area?: string };
    expect(withoutArea.area).toBeUndefined();

    clickPreset("kyoto");
    await demo.whenSettled();
    expect(listProjectedCrsFromProjWasm).toHaveBeenCalledTimes(2);
    const withArea = listProjectedCrsFromProjWasm.mock.calls[1][0] as { area?: string };
    expect(withArea.area).toBe("Japan");
    expect(pressedButtons()).toEqual(["kyoto"]);
  });
});

describe("demo wiring: defaults and footer", () => {
  beforeEach(() => {
    mountPage();
  });

  it("keeps the opening defaults (Japan, custom on, onshore off) on the first lookup", async () => {
    const { runtime, listProjectedCrsFromProjWasm } = makeRuntime();
    const demo = await start(runtime);
    expect(listProjectedCrsFromProjWasm).not.toHaveBeenCalled();

    const canvas = document.getElementById("map-canvas") as HTMLCanvasElement;
    canvas.dispatchEvent(new MouseEvent("pointerdown", { clientX: 360, clientY: 230, bubbles: true }));
    canvas.dispatchEvent(new MouseEvent("pointerup", { clientX: 360, clientY: 230, bubbles: true }));
    await demo.whenSettled();

    expect(listProjectedCrsFromProjWasm).toHaveBeenCalledTimes(1);
    const options = listProjectedCrsFromProjWasm.mock.calls[0][0] as {
      area?: string;
      includeCustomProjections?: boolean;
      includeDeprecated?: boolean;
      onshoreOnly?: boolean;
    };
    expect(options.area).toBe("Japan");
    expect(options.includeCustomProjections).toBe(true);
    expect(options.includeDeprecated).toBe(false);
    expect(options.onshoreOnly).toBe(false);

    const state = demo.getState();
    expect(state.areaMode).toBe("japan");
    expect(state.areaFilterEnabled).toBe(true);
    expect(state.includeCustomProjections).toBe(true);
    expect(state.onshoreOnly).toBe(false);
  });

  it("shows the package version in the footer", async () => {
    const { runtime } = makeRuntime();
    await start(runtime);
    expect(text("version")).toContain(`@c4h/atlas ${packageVersion}`);
  });

  it("shows how many candidates are outside Japan, and no 0-row counters", async () => {
    const rows = [
      fakeRow(),
      fakeRow({ id: "EPSG:32633", name: "WGS 84 / UTM 33N", areaName: "World" }),
      fakeRow({ id: "EPSG:3857", name: "Web Mercator", areaName: "World" }),
    ];
    const { runtime } = makeRuntime(rows);
    const demo = await start(runtime);

    clickPreset("kyoto");
    await demo.whenSettled();

    expect(text("result-count")).toBe("候補 3 件");
    expect(text("result-summary")).toBe("地域名に Japan を含まない候補: 2 件");
    expect(text("excluded-summary")).toBe("");
  });

  it("shows the excluded count reported by onExcluded, with the reason in the title", async () => {
    const listProjectedCrsFromProjWasm = vi.fn(
      async (options: { onExcluded?: (entries: { id: string; name: string; reason: string }[]) => void }) => {
        options.onExcluded?.([
          { id: "EPSG:32600", name: "Mars", reason: "Not on the Earth" },
          { id: "EPSG:9999", name: "Broken method", reason: "Unsupported conversion method" },
        ]);
        return [fakeRow()];
      },
    );
    const demo = initDemo({
      runtime: {
        initializeProjWasmRuntime: vi.fn(async () => undefined),
        listProjectedCrsFromProjWasm,
      },
      doc: document,
    });
    await demo.whenSettled();

    clickPreset("kyoto");
    await demo.whenSettled();

    expect(text("excluded-summary")).toBe("除外: 2 件");
    expect(text("result-summary")).toBe("");
    expect(document.getElementById("excluded-summary")?.getAttribute("title")).toBe(
      "地球外の CRS・PROJ 文字列にできない行",
    );
  });
});

describe("demo wiring: the map shows the selected range", () => {
  const farBbox = { west: -20, south: -60, east: 20, north: 60 };

  beforeEach(() => {
    mountPage();
  });

  it("fits the map to the candidate's bbox when the bbox is outside the view", async () => {
    const { runtime } = makeRuntime([fakeRow({ id: "EPSG:32633", bbox: farBbox })]);
    const demo = await start(runtime);

    clickPreset("kyoto");
    await demo.whenSettled();
    const before = demo.getState();
    expect(before.zoom).toBe(11);

    const row = document.querySelector<HTMLTableRowElement>('tr[data-id="EPSG:32633"]');
    row?.click();

    const after = demo.getState();
    expect(after.center[0]).toBeCloseTo(0, 9);
    expect(after.center[1]).toBeCloseTo(0, 9);
    expect(after.zoom).toBe(fitZoomForExtent(farBbox, MAP));
    expect(after.zoom).toBeLessThan(before.zoom);
  });

  it("keeps the view when the candidate's bbox is already inside it", async () => {
    const innerBbox = { west: 135.7, south: 34.98, east: 135.8, north: 35.02 };
    const { runtime } = makeRuntime([fakeRow({ id: "EPSG:6674", bbox: innerBbox })]);
    const demo = await start(runtime);

    clickPreset("kyoto");
    await demo.whenSettled();
    const before = demo.getState();

    document.querySelector<HTMLTableRowElement>('tr[data-id="EPSG:6674"]')?.click();

    const after = demo.getState();
    expect(after.center).toEqual(before.center);
    expect(after.zoom).toBe(before.zoom);
  });

  it("moves the view with 選んだ CRS の範囲へ and 日本全体", async () => {
    const { runtime } = makeRuntime([fakeRow({ id: "EPSG:32633", bbox: farBbox })]);
    const demo = await start(runtime);

    const fitCrs = document.getElementById("fit-crs-button") as HTMLButtonElement;
    const fitJapan = document.getElementById("fit-japan-button") as HTMLButtonElement;
    expect(fitCrs.disabled).toBe(true);

    clickPreset("kyoto");
    await demo.whenSettled();
    document.querySelector<HTMLTableRowElement>('tr[data-id="EPSG:32633"]')?.click();
    expect(demo.getState().zoom).toBe(2);

    fitJapan.click();
    const japanView = demo.getState();
    expect(japanView.center[0]).toBeCloseTo(138, 9);
    expect(japanView.center[1]).toBeCloseTo(33, 9);
    expect(japanView.zoom).toBe(4);

    expect(fitCrs.disabled).toBe(false);
    fitCrs.click();
    const crsView = demo.getState();
    expect(crsView.center[0]).toBeCloseTo(0, 9);
    expect(crsView.zoom).toBe(2);
  });
});

describe("demo wiring: the preset rows stay in sight", () => {
  const fixture = [
    fakeRow({ id: "EPSG:6674", name: "JGD2011 / Japan Plane Rectangular CS VI" }),
    fakeRow({ id: "EPSG:6676", name: "JGD2011 / Japan Plane Rectangular CS VIII" }),
    fakeRow({ id: "EPSG:6677", name: "JGD2011 / Japan Plane Rectangular CS IX" }),
    fakeRow({ id: "EPSG:6690", name: "JGD2011 / UTM zone 53N" }),
    fakeRow({ id: "UTJCP:ZONE-A", name: "Japan City Plans Polyconic Grid Zone A", definitionType: "custom" }),
    fakeRow({ id: "UTJCP:ZONE-B", name: "Japan City Plans Polyconic Grid Zone B", definitionType: "custom" }),
  ];

  function rowOrder(): string[] {
    return [...document.querySelectorAll<HTMLTableRowElement>("#candidate-body tr[data-id]")].map(
      (row) => row.dataset.id ?? "",
    );
  }

  beforeEach(() => {
    mountPage();
  });

  it("lists the custom rows first and keeps the engine order otherwise", async () => {
    const { runtime } = makeRuntime(fixture);
    const demo = await start(runtime);

    clickPreset("kyoto");
    await demo.whenSettled();

    expect(rowOrder()).toEqual([
      "UTJCP:ZONE-A",
      "UTJCP:ZONE-B",
      "EPSG:6674",
      "EPSG:6676",
      "EPSG:6677",
      "EPSG:6690",
    ]);
  });

  it("selects the row each preset label promises and shows its range and detail", async () => {
    const { runtime } = makeRuntime(fixture);
    const demo = await start(runtime);

    for (const preset of PRESETS) {
      clickPreset(preset.id);
      await demo.whenSettled();

      const expected = preset.showRows.find((id) => fixture.some((row) => row.id === id));
      const selected = document.querySelector<HTMLTableRowElement>("tr.selected");
      expect(selected?.dataset.id, `preset ${preset.id}`).toBe(expected);
      expect(text("detail-body"), `preset ${preset.id}`).toContain(expected ?? "");
    }
  });

  it("moves only the table box to the selected row, never the page", async () => {
    const scrollSpy = vi.fn();
    (Element.prototype as unknown as { scrollIntoView?: unknown }).scrollIntoView = scrollSpy;
    const { runtime } = makeRuntime(fixture);
    const demo = await start(runtime);

    // jsdom has no layout: give the table box a height and the selected row a position below it.
    const box = document.querySelector<HTMLElement>(".atlas-table-scroll")!;
    let scrollTop = 0;
    Object.defineProperty(box, "clientHeight", { configurable: true, get: () => 100 });
    Object.defineProperty(box, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      }
    });
    const rowProto = HTMLTableRowElement.prototype as unknown as object;
    const offsetTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetTop");
    const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
    Object.defineProperty(rowProto, "offsetTop", {
      configurable: true,
      get(this: HTMLTableRowElement) {
        return this.classList.contains("selected") ? 500 : 0;
      }
    });
    Object.defineProperty(rowProto, "offsetHeight", { configurable: true, get: () => 20 });
    try {
      clickPreset("tokyo");
      await demo.whenSettled();
    } finally {
      delete (rowProto as { offsetTop?: unknown }).offsetTop;
      delete (rowProto as { offsetHeight?: unknown }).offsetHeight;
      void offsetTop;
      void offsetHeight;
    }

    expect(scrollSpy).not.toHaveBeenCalled();
    // The row bottom (500 + 20) is aligned with the box bottom (100 high); the sticky heading is 0 high here.
    expect(scrollTop).toBe(420);
  });

  it("keeps the full name of the candidate in the name cell title", async () => {
    const rows = [fakeRow({ id: "EPSG:6674", name: "JGD2011 / Japan Plane Rectangular CS VI" })];
    const { runtime } = makeRuntime(rows);
    const demo = await start(runtime);

    clickPreset("kyoto");
    await demo.whenSettled();

    const nameCell = document.querySelector<HTMLTableCellElement>("td.atlas-name-cell");
    expect(nameCell?.textContent).toBe("JGD2011 / Japan Plane Rectangular CS VI");
    expect(nameCell?.getAttribute("title")).toBe("JGD2011 / Japan Plane Rectangular CS VI");
  });

  it("labels the map zoom in Japanese", async () => {
    const { runtime } = makeRuntime(fixture);
    await start(runtime);
    expect(text("map-label")).toBe("地図（ズーム 5）");
  });
});

describe("demo wiring: reset", () => {
  beforeEach(() => {
    mountPage();
  });

  it("returns the filters and the map position to the opening defaults", async () => {
    const { runtime } = makeRuntime();
    const demo = await start(runtime);

    clickPreset("world");
    await demo.whenSettled();
    const onshore = document.getElementById("onshore-only") as HTMLInputElement;
    onshore.checked = true;
    onshore.dispatchEvent(new Event("change", { bubbles: true }));
    await demo.whenSettled();
    expect(demo.getState().areaFilterEnabled).toBe(false);

    (document.getElementById("clear-button") as HTMLButtonElement).click();
    await demo.whenSettled();

    const state = demo.getState();
    expect(state.areaMode).toBe("japan");
    expect(state.areaFilterEnabled).toBe(true);
    expect(state.includeCustomProjections).toBe(true);
    expect(state.includeDeprecated).toBe(false);
    expect(state.onshoreOnly).toBe(false);
    expect(state.center).toEqual([137.5, 36.5]);
    expect(state.zoom).toBe(5);
    expect(state.markers).toEqual([]);

    expect((document.getElementById("area-enabled") as HTMLInputElement).checked).toBe(true);
    expect((document.getElementById("onshore-only") as HTMLInputElement).checked).toBe(false);
    expect((document.getElementById("custom-enabled") as HTMLInputElement).checked).toBe(true);
    expect((document.getElementById("area-mode") as HTMLSelectElement).value).toBe("japan");
    expect(text("status")).toBe("リセットしました。");
  });
});
