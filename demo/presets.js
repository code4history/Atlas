/**
 * Preset values for the candidate CRS demo (data only — this module never touches the DOM).
 *
 * The demo page (`demo/main.js`) and the tests (`tests/demo-presets.test.ts`,
 * `tests/demo-wiring.test.ts`) import these values, so the numbers live here and nowhere else.
 * A typo shows up as a test whose contrast no longer splits.
 *
 * Each button label names the condition and the expected result in one line
 * (like `京都（VI 系・B 帯）`), so the page needs no separate explanation line.
 *
 * `showRows` lists the candidate rows the label promises. After the lookup the demo selects the
 * first one that is in the result, draws its range on the map and brings the row into view.
 * The custom rows are listed at the top of the table, so a label row like `B 帯` stays visible
 * at the first line even when the selection scrolls.
 *
 * `buildLookupOptions` is the single place that copies a preset input onto the arguments of
 * `listProjectedCrsFromProjWasm`; the demo and the tests both use it so the copy cannot drift.
 */

const KYOTO = Object.freeze({ west: 135.6, south: 34.9, east: 135.9, north: 35.1 });
const TOKYO = Object.freeze({ west: 139.6, south: 35.6, east: 139.85, north: 35.75 });

/**
 * Area names accepted by the proj.db `area` filter, keyed by the demo's select values.
 *
 * This is the single place the mapping is written down: `demo/main.js` reads it for the `auto`
 * area it derives from a marker as well, so the select values, the derived area and the preset
 * lookup can never disagree.
 */
export const AREA_BY_MODE = Object.freeze({
  japan: "Japan",
  united_states: "United States",
  korea: "Korea",
  china: "China",
});

function presetInput(extent, { areaFilterEnabled, includeCustomProjections }) {
  return Object.freeze({
    extent,
    areaFilterEnabled,
    areaMode: "japan",
    includeCustomProjections,
    onshoreOnly: false,
    includeDeprecated: false,
  });
}

export const PRESETS = Object.freeze([
  {
    id: "kyoto",
    label: "京都（VI 系・B 帯）",
    showRows: Object.freeze(["EPSG:6674", "UTJCP:ZONE-B"]),
    input: presetInput(KYOTO, { areaFilterEnabled: true, includeCustomProjections: true }),
  },
  {
    id: "tokyo",
    label: "東京（VIII・IX 系・A 帯）",
    showRows: Object.freeze(["EPSG:6677", "EPSG:6676", "UTJCP:ZONE-A"]),
    input: presetInput(TOKYO, { areaFilterEnabled: true, includeCustomProjections: true }),
  },
  {
    id: "no-custom",
    label: "カスタムなし（B 帯なし）",
    showRows: Object.freeze(["EPSG:6674"]),
    input: presetInput(KYOTO, { areaFilterEnabled: true, includeCustomProjections: false }),
  },
  {
    id: "world",
    label: "地域で絞らない（世界）",
    showRows: Object.freeze(["EPSG:6674"]),
    input: presetInput(KYOTO, { areaFilterEnabled: false, includeCustomProjections: true }),
  },
]);

/** Find one preset by its id. */
export function findPreset(presetId) {
  return PRESETS.find((preset) => preset.id === presetId);
}

/**
 * Copy one preset input (or the current control state) onto the lookup arguments.
 *
 * `areaFilterEnabled: false` leaves `area` out entirely rather than passing `undefined`, so the
 * no-filter case is the same object shape the engine has always received.
 * For `areaMode: 'auto'` the caller supplies the area it derived from the markers as `autoArea`.
 */
export function buildLookupOptions(input, { autoArea } = {}) {
  const area = input.areaFilterEnabled
    ? input.areaMode === "auto"
      ? autoArea
      : AREA_BY_MODE[input.areaMode]
    : undefined;

  const options = {
    extent: {
      west: input.extent.west,
      south: input.extent.south,
      east: input.extent.east,
      north: input.extent.north,
    },
    includeDeprecated: input.includeDeprecated ?? false,
    onshoreOnly: input.onshoreOnly ?? false,
    includeCustomProjections: input.includeCustomProjections ?? false,
  };
  if (area !== undefined) options.area = area;
  return options;
}
