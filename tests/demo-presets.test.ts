/**
 * Demo presets: every preset in `demo/presets.js` must split with the real lookup engine.
 *
 * This file calls `listProjectedCrsFromProjWasm` (from `src`, not `dist`) with the exact inputs
 * the demo page uses and reads the arguments through the same `buildLookupOptions` helper the
 * page uses, so a wrong number in the presets or a wrong copy in the page shows up here.
 *
 * Counts are logged, not baked: the assertions check which systems the contrast promises,
 * not the exact size of the catalog.
 */
import { describe, expect, it } from "vitest";
import {
  listProjectedCrsFromProjWasm,
  type ListProjectedCrsFromProjWasmOptions,
  type ProjectedCrsInfo,
} from "../src/proj-wasm-crs.ts";
import { buildLookupOptions, findPreset } from "../demo/presets.js";

const CALL_TIMEOUT_MS = 60_000;

async function listWithTimeout(
  options: ListProjectedCrsFromProjWasmOptions,
): Promise<ProjectedCrsInfo[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      listProjectedCrsFromProjWasm(options),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`listProjectedCrsFromProjWasm did not answer within ${CALL_TIMEOUT_MS} ms`)),
          CALL_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function presetOptions(presetId: string): ListProjectedCrsFromProjWasmOptions {
  const preset = findPreset(presetId);
  if (preset === undefined) throw new Error(`preset ${presetId} is missing`);
  return buildLookupOptions(preset.input);
}

function ids(rows: ProjectedCrsInfo[]): string[] {
  return rows.map((row) => row.id);
}

function hasAreaNameWithoutJapan(rows: ProjectedCrsInfo[]): boolean {
  return rows.some((row) => !row.areaName.includes("Japan"));
}

describe("demo presets: kyoto and tokyo", () => {
  it(
    "moves the plane rectangular systems between Kyoto and Tokyo",
    async () => {
      const kyoto = await listWithTimeout(presetOptions("kyoto"));
      const tokyo = await listWithTimeout(presetOptions("tokyo"));
      console.info(`[demo-presets] kyoto ${kyoto.length} rows, tokyo ${tokyo.length} rows`);

      expect(ids(kyoto)).toContain("EPSG:6674");
      expect(ids(kyoto)).not.toContain("EPSG:6677");
      expect(ids(tokyo)).toContain("EPSG:6677");
      expect(ids(tokyo)).toContain("EPSG:6676");
      expect(ids(tokyo)).not.toContain("EPSG:6674");
    },
    CALL_TIMEOUT_MS * 2 + 60_000,
  );
});

describe("demo presets: no-custom", () => {
  it(
    "adds only the historical grid zone B and exactly one row when custom projections are in",
    async () => {
      const without = await listWithTimeout(presetOptions("no-custom"));
      const withGrid = await listWithTimeout(presetOptions("kyoto"));
      console.info(
        `[demo-presets] no-custom ${without.length} rows, kyoto ${withGrid.length} rows`,
      );

      expect(ids(withGrid)).toContain("UTJCP:ZONE-B");
      expect(ids(without)).not.toContain("UTJCP:ZONE-B");
      expect(withGrid.length).toBe(without.length + 1);
    },
    CALL_TIMEOUT_MS * 2 + 60_000,
  );
});

describe("demo presets: world", () => {
  it(
    "survives the no-filter sequence and returns the same kyoto list after world and back",
    async () => {
      const kyoto = presetOptions("kyoto");
      const world = presetOptions("world");
      const worldWithoutCustomProjections = buildLookupOptions({
        ...findPreset("world")!.input,
        includeCustomProjections: false,
      });

      const excludedByCall: number[] = [];
      const run = async (options: ListProjectedCrsFromProjWasmOptions) => {
        let excluded = 0;
        const rows = await listWithTimeout({
          ...options,
          onExcluded: (entries) => {
            excluded += entries.length;
          },
        });
        excludedByCall.push(excluded);
        return rows;
      };

      const noArea = await run(worldWithoutCustomProjections);
      const noAreaCustom = await run(world);
      const japanCustom = await run(kyoto);
      const noAreaAgain = await run(world);

      console.info(
        `[demo-presets] world: no area ${noArea.length} rows, no area + custom ${noAreaCustom.length} rows, ` +
        `Japan + custom ${japanCustom.length} rows, no area again ${noAreaAgain.length} rows; ` +
        `excluded ${excludedByCall.join(", ")}`,
      );

      // The third call is the one that used to fail after the no-filter calls.
      expect(ids(japanCustom)).toContain("EPSG:6674");
      expect(ids(japanCustom)).toContain("UTJCP:ZONE-B");

      // A round trip through the presets must not error and must come back to the same list.
      const roundTripKyoto = await run(kyoto);
      const roundTripWorld = await run(world);
      const roundTripKyotoAgain = await run(kyoto);

      console.info(
        `[demo-presets] world round trip: kyoto ${roundTripKyoto.length} rows, world ${roundTripWorld.length} rows, ` +
        `kyoto again ${roundTripKyotoAgain.length} rows`,
      );

      for (const rows of [noArea, noAreaCustom, japanCustom, noAreaAgain, roundTripKyoto, roundTripWorld, roundTripKyotoAgain]) {
        expect(rows.length).toBeGreaterThan(0);
      }
      expect(roundTripWorld.length).toBeGreaterThan(roundTripKyoto.length);
      expect(hasAreaNameWithoutJapan(roundTripWorld)).toBe(true);
      expect(ids(roundTripKyotoAgain)).toEqual(ids(roundTripKyoto));
      expect(ids(japanCustom)).toEqual(ids(roundTripKyoto));
    },
    CALL_TIMEOUT_MS * 7 + 60_000,
  );
});
