# Atlas

[![CI](https://github.com/code4history/Atlas/actions/workflows/test.yml/badge.svg)](https://github.com/code4history/Atlas/actions/workflows/test.yml)

Candidate CRS lookup for Maplat, usable from Node.js and browser runtimes.
Atlas searches `proj.db` through `proj-wasm` and can optionally merge JSON-defined custom projections such as UTJCP historical zones.

日本語のREADMEは[こちら](./README.ja.md)。

## Features

- Lookup projected CRS candidates from a geographic extent
- Filter by area string, deprecated flag, and onshore-only preference
- Apply configurable bbox padding during containment tests
- Merge built-in or user-provided JSON projection definitions
- Keep browser demo logic outside the published package surface

## Requirements

- Node.js >= 22
- pnpm 12.x for development (CI is pinned to 12.x)

## Installation

<!-- release-pinned:start -->
### pnpm

```sh
pnpm add @c4h/atlas
```

### npm

```sh
npm install @c4h/atlas
```
<!-- release-pinned:end -->

## Basic Usage

```ts
import { listProjectedCrsFromProjWasm } from "@c4h/atlas";

const rows = await listProjectedCrsFromProjWasm({
  extent: { west: 135.4, south: 34.55, east: 135.65, north: 34.8 },
  area: "Japan",
  onshoreOnly: true,
});

console.log(rows.map((row) => row.id));
```

`transformLonLatArrayToProjected` converts a lon/lat array (degrees, lon-lat order) into the
projected coordinates of a candidate CRS. The return value is always `[easting, northing]`,
in the same order and count as the input, or `null`.

```ts
import { listProjectedCrsFromProjWasm, transformLonLatArrayToProjected } from "@c4h/atlas";

const [target] = await listProjectedCrsFromProjWasm({
  extent: { west: 135.6, south: 34.9, east: 135.9, north: 35.1 },
  area: "Japan",
  onshoreOnly: true,
});

const projected = await transformLonLatArrayToProjected(target, [
  [135.6, 34.9],
  [135.9, 35.1],
]);

console.log(projected); // [[easting, northing], [easting, northing]] or null
```

`null` means "not transformable as a business outcome". It is returned for an empty input,
for a non-finite input or output component (no partial success), and for a target whose
definition PROJ cannot read, is not a CRS, has axes that are not east/north, has units that are
not metres (units are never converted), or cannot be reached from lon/lat on the Earth (for
example a CRS of the Moon). `null` is used for nothing else: when the
transformation fails on the implementation side (a PROJ object cannot be created, or a proj-wasm
call fails, for example because the wasm memory is full), the function throws, so such a failure is
never mistaken for an untransformable target.
The function accepts lon/lat degree input only.

### Units

Coordinates are only meaningful together with their unit. `transformLonLatToCandidate` converts the
same lon/lat degrees and returns the points with the linear unit they are in: `{ points, unit }`,
where `unit` is a `LinearUnit` (`{ name, metresPerUnit }`, the number of metres in one unit).

- For a CRS, the unit comes from the axis information of PROJ. A CRS in metres gives
  `{ name: "metre", metresPerUnit: 1 }`; a CRS in feet gives its own name and factor, for example
  `{ name: "US survey foot", metresPerUnit: 1200 / 3937 }` for `EPSG:2227`. Only a CRS whose
  coordinate system is Cartesian (a projected CRS, not a geographic CRS whose axes are in degrees),
  whose axes are east/north in two dimensions, and whose two axes have the same unit, is
  transformed; any other target gives `null`.
- For a pipeline of a custom or user definition (the bundled UTJCP historical zones, for example),
  the definition describes the grid-to-lon/lat direction, so the points come back in the grid unit
  of the row: the `unit` of the definition. The three historical zones declare
  `{ name: "yard (Japan City Plans)", metresPerUnit: 0.9143985307444408 }`. A pipeline row without
  `unit`, or with a `unit` that is not a linear unit (an empty `name`, a `metresPerUnit` that is not
  a positive finite number), cannot be transformed and gives `null`, so a user projection file that
  holds pipelines has to give each of them a usable `unit`.
- `transformLonLatArrayToProjected` keeps its contract: it uses the same conversion and returns the
  points only when the unit is metre, and `null` otherwise.
- Units are never converted by Atlas. The points stay in the unit of the candidate; converting them,
  or writing them out again, is up to the caller (Teiresias does it for the transformer built here).

```ts
import { listProjectedCrsFromProjWasm, transformLonLatToCandidate } from "@c4h/atlas";

const rows = await listProjectedCrsFromProjWasm({
  extent: { west: 135.6, south: 34.9, east: 135.9, north: 35.1 },
  area: "Japan",
  includeCustomProjections: true,
  onshoreOnly: false,
});
const zoneB = rows.find((row) => row.id === "UTJCP:ZONE-B");

const converted = await transformLonLatToCandidate(zoneB!, [[135.75, 35.0]]);

console.log(converted?.unit); // { name: "yard (Japan City Plans)", metresPerUnit: 0.9143985307444408 }
console.log(converted?.points); // [[x, y]] in that unit, or null
```

### Using Atlas with Teiresias

`createCandidateTransformer(rows)` turns candidate rows into a transformer with the same shape as
the `CandidateTransformer` of [`@c4h/teiresias`](https://github.com/code4history/Teiresias), so the
candidates found by Atlas can be ranked by `estimateCrs`. Atlas does not depend on Teiresias; the
types match by shape. The transformer returns `null` for a geo basis other than
`{ kind: "lonlat_deg", axisOrder: "lon-lat" }` and for an id that is not among the rows. Otherwise it
returns a plain point list for a candidate in metres (the same points as
`transformLonLatArrayToProjected`) and `{ points, unit }` for a candidate in another unit, and throws
what the conversion throws. Teiresias takes the unit of that result, so the points of a historical
grid are ranked and written out in yards. The rows are copied, `unit` included, when the transformer
is created.

```ts
import { createCandidateTransformer, listProjectedCrsFromProjWasm } from "@c4h/atlas";
import { estimateCrs } from "@c4h/teiresias";

const rows = await listProjectedCrsFromProjWasm({
  extent: { west: 135.6, south: 34.9, east: 135.9, north: 35.1 },
  area: "Japan",
});

const result = await estimateCrs(gcps, rows, {
  transformer: createCandidateTransformer(rows),
});
```

### CRS of other celestial bodies

proj.db also holds CRS of other celestial bodies (the Moon, Mars, ...: most of the `IAU_2015`
authority and a few `ESRI` rows), many with a world-wide extent. `listProjectedCrsFromProjWasm`
leaves them out by default: transformations start from lon/lat on the Earth, PROJ has no operation
to another body, and with the bundled proj-wasm the exceptions this raises pile up until the runtime
stops answering. The test uses the celestial body proj.db gives for each CRS (its ellipsoid's
`celestial_body`, reported by PROJ as `celestialBodyName`); `IAU_2015` rows of the Earth stay.
No PROJ object is created for the rows left out.

- The rows left out are reported through `onExcluded` with the reason
  `Not on the Earth (celestial body: <name>)` (for a Kyoto extent without `area`: 2,046 rows, and
  the result goes from 2,213 to 167 rows).
- Pass `includeOtherCelestialBodies: true` to keep them (for example to list them). Do not pass such
  rows in bulk to `transformLonLatArrayToProjected`, nor through `createCandidateTransformer` to the
  `estimateCrs` of Teiresias: `estimateCrs` transforms every candidate it is given, so the runtime can
  stop answering, and a candidate whose transformation fails makes the whole estimate fail.

### Rows the bundled proj-wasm cannot export

Some proj.db rows throw inside the bundled proj-wasm when they are exported. Atlas avoids those
exports instead of letting the runtime break (the list is measured per proj-wasm version):

- Rows whose PROJ string cannot be produced (30 rows, for example `EPSG:32600` and `ESRI:54051`)
  are left out of the search result. Pass `onExcluded` to receive them once per search as
  `ProjectedCrsExclusion[]` (`{ id, name, reason }`), together with the rows of other celestial
  bodies above.
- Rows whose WKT2 cannot be produced (992 rows: all `IGNF` rows and part of `IAU_2015`) stay in the
  result with `wkt2: null`. `wkt2` can therefore be `null` for proj.db rows as well as for custom
  projections.

```ts
const rows = await listProjectedCrsFromProjWasm({
  extent,
  onExcluded: (excluded) => console.log(excluded.map(({ id, reason }) => `${id}: ${reason}`)),
});
```

Within one process, the proj.db listing and each row's WKT2 and PROJ string are built once and reused
by later searches.

### Network access and untrusted input

**PROJ and the network.** By default Atlas does not let PROJ use the network: a search or a
transformation sends no request, and everything is computed from the bundled `proj.db`.

Some transformations are more accurate with a grid file (a datum shift grid). To let PROJ download
the grids it needs, start the runtime with `enableNetwork: true` before any other Atlas call:

```ts
import { initializeProjWasmRuntime } from "@c4h/atlas";

await initializeProjWasmRuntime({ enableNetwork: true });
```

- PROJ then sends requests to `https://cdn.proj.org` (the grid file server of the PROJ project, a
  third party) when a transformation that uses a grid is created or first used. The names of the
  files it asks for show which region you are working on.
- When that server cannot be reached, PROJ waits for the request to fail and then transforms
  without the grid, so the same call can give different results online and offline. With the
  default (no network) the result does not depend on the connection.
- Without the grid PROJ uses the best transformation it has in `proj.db`. Measured for
  NAD27 / UTM zone 11N (`EPSG:26711`) at Los Angeles: 1.5 m between the two results.
- The setting holds for the whole process (or page) and is fixed when the runtime starts. A later
  call that asks for a different value throws.

**Definition texts.** The `proj4` of a row you pass to `transformLonLatArrayToProjected`,
`transformLonLatToCandidate` or `createCandidateTransformer`, and the `proj4` / `pipeline` of a
`userProjection` row, are handed to PROJ. They are PROJ strings (a CRS or a pipeline) or WKT;
PROJJSON is not supported. Atlas does not hand over a definition that contains a URL (`://`) or a
backslash, starts with `{` or `[` (PROJJSON), is longer than 16,384 characters, or is not a string:
the transformation gives `null`, and such a row of a `userProjection` file is skipped. If the definitions come from people
you do not trust, also limit how many different ones a process accepts (see the known limit below).

**`userProjection`.** This option names a JSON file of extra projection definitions, and Atlas
reads whatever it names. Pass a fixed value or one you have checked; do not pass on a string a user
typed.

- Accepted: `data:`, `file:` and `https:` URLs, at most 8 MiB. `http:` is accepted only for
  `localhost` and, in a browser, for the page's own origin. A plain path is read as a local file.
  Redirects are not followed.
- The file is an array of rows, or an object with that array in `projections`. A row needs
  `authority`, `code` and `name` (non-empty strings), `bbox` (`west`, `south`, `east`, `north` as
  finite numbers) and `proj4` or `pipeline`; `areaName`, `deprecated`, `wkt2`, `isApproximate`,
  `source` and `unit` are optional. Rows that do not fit are skipped.
- A file that cannot be read, is not JSON or holds no such array makes the search throw. The
  message names the file without credentials, query string or content.

**`projWasmAssetBaseUrl`.** In a browser the proj-wasm runtime (worker scripts and WebAssembly,
that is, code) is loaded from this URL. Use a fixed value, never one taken from user input. While
the runtime starts, Atlas sends the page's `fetch` requests for `proj.db` and `proj.ini` to this
base; the page's own `fetch` is back in place once it has started.

### Known limit of proj-wasm 0.1.0-alpha8

proj-wasm 0.1.0-alpha8 does not get back all memory when a PROJ object is released, and the wasm
memory is capped at 2 GiB: about 200,000 objects created in one process fill it. Atlas therefore
keeps its PROJ objects instead of creating them again:

- Searches reuse the expanded rows (4,000 searches in one process were measured).
- `transformLonLatArrayToProjected` (and the transformer from `createCandidateTransformer`) keeps one
  transformation per target CRS, for up to 4,096 targets; beyond that the least recently used one is
  released. Repeated calls therefore do not use up the memory (210,000 calls in one process were
  measured).

Only a process that keeps cycling through more than 4,096 different targets creates objects again.

A target is told apart by its definition text. What Atlas remembers per definition (what it read
from it, its transformation, and the answer that no transformation exists) is kept for the 4,096
most recently used definitions, so that memory does not grow without bound; a definition that has
been dropped is read again when it comes back. Every new definition still creates PROJ objects, so
a process that keeps receiving different definitions will fill the wasm memory in the end (110,000
different definitions in one process were measured without a failure). If definitions come from
outside, limit how many different ones a process accepts.

If the memory does run out, the calls throw instead of returning `null`; start a new process (or
reload the page) then.

## API

Everything below is exported from `@c4h/atlas`.

### Functions

| Name | What it does |
|---|---|
| `listProjectedCrsFromProjWasm(options)` | Lists projected CRS candidates whose area of use contains `options.extent` (see Basic Usage). Returns `ProjectedCrsInfo[]`. |
| `initializeProjWasmRuntime(options?)` | Loads the bundled proj-wasm runtime ahead of the first search. Optional; the other calls load it on demand. `enableNetwork: true` lets PROJ download grid files (see Network access and untrusted input). |
| `transformLonLatArrayToProjected(target, points, options?)` | Transforms lon/lat degrees (lon-lat order) into `[easting, northing]` of one candidate, in metres only. |
| `transformLonLatToCandidate(target, points, options?)` | Transforms lon/lat degrees (lon-lat order) into the coordinates of one candidate and returns them with their linear unit (`{ points, unit }`; see Units). |
| `createCandidateTransformer(rows, options?)` | Builds an `AtlasCandidateTransformer` for Teiresias' `estimateCrs` (see Using Atlas with Teiresias). |
| `isProjectedPrjPath(pathname)` | Tells whether a `.prj` path of the bundled Japanese WKT collection is a projected CRS. |
| `inferDatumFamily(pathname)` | Reads the datum family (`CandidateDatumFamily`) from such a path. |
| `inferKind(pathname)` | Reads the kind of projection (`CandidateKind`) from such a path. |
| `isScopeIncluded(kind, scope)` | Tells whether a `CandidateKind` belongs to a `CandidateSeedScope` (`"core"` or `"all"`). |
| `inferWgsEquivalent(datumFamily)` | `true` unless the datum family is the old Tokyo datum. |
| `extractAuthorityIdFromWkt(wkt)` | Returns the last `ID["authority","code"]` of a WKT string as a `CandidateAuthorityId`, or `undefined`. |
| `extractWktName(wkt)` | Returns the name of the root CRS of a WKT string. |
| `inferPriority(kind)` | Returns the sort priority of a `CandidateKind` (higher comes first). |
| `inferApproximateBbox(pathname, kind)` | Returns an approximate `CandidateBbox` (the UTM zone, the world for Web Mercator, Japan otherwise). |
| `bboxToPolygonWkt(bbox)` | Writes a `CandidateBbox` as a WKT `POLYGON`. |

### Types

| Name | What it describes |
|---|---|
| `ProjectedCrsInfo` | One candidate: `id`, `authority`, `code`, `name`, `areaName`, `deprecated`, `bbox`, `wkt2`, `proj4` and optional details. A custom or user pipeline row also carries the `unit` of its grid. |
| `LinearUnit` | A linear unit of coordinates: `{ name, metresPerUnit }`, the number of metres in one unit. |
| `ProjectedCrsExclusion` | A row left out of a search, with the reason (given to `onExcluded`). |
| `ListProjectedCrsFromProjWasmOptions` | Options of `listProjectedCrsFromProjWasm`. |
| `InitializeProjWasmRuntimeOptions` | Options of `initializeProjWasmRuntime` (`projWasmAssetBaseUrl`, `enableNetwork`). |
| `TransformLonLatToProjectedOptions` | Options of `transformLonLatArrayToProjected`, `transformLonLatToCandidate` and `createCandidateTransformer`. |
| `AtlasCandidateTransformer` | The transformer `createCandidateTransformer` returns: a plain point list for a candidate in metres, otherwise `{ points, unit }`, or `null`. |
| `AtlasGeoBasisLike` | The geo basis a transformer receives (compatible with Teiresias' `GeoBasis`). |
| `CandidateCrsExtent` | A lon/lat extent `{ west, south, east, north }`. |
| `CandidateBbox` | A lon/lat bounding box `{ west, south, east, north }`. |
| `CandidateAuthorityId` | `{ authority, code }`. |
| `CandidateDatumFamily` | `"wgs84" \| "tokyo" \| "jgd2000" \| "jgd2011" \| "jgd2024"`. |
| `CandidateKind` | `"web_mercator" \| "utm" \| "japan_plane_rectangular" \| "japan_land_area" \| "regional_map" \| "weather_map"`. |
| `CandidateSeedScope` | `"core" \| "all"`. |

## Development

- `pnpm run dev`: start the local demo site
- `pnpm run build`: build the published package into `dist/`
- `pnpm run build:demo`: build the GitHub Pages demo into `dist-demo/`
- `pnpm run verify:demo`: build and verify the GitHub Pages artifact
- `pnpm run test`: run the Vitest suite

For an install of this repository on its own (outside a larger pnpm workspace), copy the CI
settings first: `cp ci/pnpm-workspace.ci.yaml pnpm-workspace.yaml && pnpm install --frozen-lockfile`.
Do not commit the copied `pnpm-workspace.yaml`.

## Publish

`pnpm publish` is guarded by `prepublishOnly`, which runs:

- `pnpm run test`
- `pnpm run typecheck`
- `pnpm run build`
- `pnpm run verify:demo`
- `pnpm run verify:packed-browser`

Releases are published from GitHub Actions (`.github/workflows/publish.yml`). Changes are listed
in [CHANGELOG.md](./CHANGELOG.md).

## Demo

- Root portal: `index.html`
- Demo app: `demo/crs-candidate-lookup.html`
- Benchmark demo: `demo/benchmark.html` (proj-wasm against proj4js on the same points and CRSs: elapsed time, success and failure counts, round-trip error, the difference of the two engines' forward output, and the message behind every failure; bundled Japan place data with its sources in `demo/data/benchmark-places.provenance.json`)
- GitHub Pages target: `https://code4history.github.io/Atlas/`

The demo page has four presets. Each button name states the condition and the expected result:

- `京都（VI 系・B 帯）` (Kyoto): the Kyoto extent finds the plane rectangular VI system (`EPSG:6674`) and the historical grid zone B (`UTJCP:ZONE-B`).
- `東京（VIII・IX 系・A 帯）` (Tokyo): the Tokyo extent finds the VIII and IX systems and the historical grid zone A.
- `カスタムなし（B 帯なし）` (no custom projections): the Kyoto extent without the historical grid projections, so zone B is absent.
- `地域で絞らない（世界）` (no area filter): the Kyoto extent without the Japan area filter, so CRSs from outside Japan join the list.

Pressing a preset puts markers on the four corners of its extent, fits the map to it, runs one lookup, and selects the row named in the button so it is visible in the table. Custom rows (historical grids) are listed first. Selecting a candidate row draws that CRS range as a blue frame on the map and fits the view to the frame when it is out of view. The 選んだ CRS の範囲へ and 日本全体 buttons move the view as well. The toggles, area select and map controls keep working afterwards.

## License

MIT License. See [LICENSE](./LICENSE).

The npm package also redistributes runtime files of proj-wasm (PROJ compiled to WebAssembly, `proj.db`
and the worker scripts). Their notices are in [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md).
