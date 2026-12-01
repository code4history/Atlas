/**
 * Preset values for the benchmark demo (data only — this module never touches the DOM).
 *
 * The page (`demo/benchmark.js`) and the tests (`tests/benchmark-engine.test.ts`,
 * `tests/benchmark-wiring.test.ts`) import these values, so the numbers and the expectation line
 * live here and nowhere else.
 *
 * Each button label names the condition and the expected result in one line (no A/B contrast),
 * and `expectation` is the one-line summary shown while that preset is pressed (35 characters
 * at most); nothing is shown while no preset is pressed.
 *
 * An option's `input` is what the controls of the page show: a dataset category, a point limit
 * (`"all"` or a number), the number of laps through that point set (`laps`) and a CRS scope. The
 * work count of a run is `laps` times the number of points selected, which is why it is written
 * as laps here instead of a raw number.
 */

function presetInput(crsScope) {
  return Object.freeze({
    category: "mountain-summit",
    pointLimit: "all",
    laps: 1,
    crsScope: Object.freeze(crsScope),
  });
}

export const BENCHMARK_PRESETS = Object.freeze([
  {
    id: "engine-coverage",
    title: "エンジンの対応範囲",
    options: [
      {
        id: "a",
        label: "IX 系（EPSG:2451）・両エンジン成功",
        expectation: "両エンジンが全点成功し、差は小さい",
        input: presetInput({ kind: "crs", id: "EPSG:2451" }),
      },
      {
        id: "b",
        label: "歴史グリッド B 帯・proj4js 全点失敗",
        expectation: "proj4js は「pipeline を読めない」失敗",
        input: presetInput({ kind: "crs", id: "UTJCP:ZONE-B" }),
      },
    ],
  },
]);

/** Find one preset option by contrast id and option id. */
export function findBenchmarkPreset(presetId, optionId) {
  return BENCHMARK_PRESETS.find((preset) => preset.id === presetId)?.options.find(
    (option) => option.id === optionId,
  );
}

/** The work count of a run: one lap is one pass through the selected point set. */
export function presetWorkCount(input, pointCount) {
  const laps = Math.max(1, Math.floor(Number(input?.laps ?? 1)));
  return Math.max(0, Math.floor(Number(pointCount)) * laps);
}
