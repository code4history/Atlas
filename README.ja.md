# Atlas

[![CI](https://github.com/code4history/Atlas/actions/workflows/test.yml/badge.svg)](https://github.com/code4history/Atlas/actions/workflows/test.yml)

Maplat 向けの candidate CRS lookup ライブラリです。Node.js とブラウザ runtime の両方から利用できます。
`proj-wasm` 経由で `proj.db` を検索し、UTJCP のような JSON 定義の追加投影系も統合できます。

English README is [here](./README.md).

## 主な機能

- 地理 extent から投影 CRS 候補を検索
- area 文字列、deprecated、onshore-only で絞り込み
- bbox contains 判定に padding を適用
- built-in / user JSON の追加投影系を統合
- ブラウザ用デモは公開 package の runtime surface から分離

## 要件

- Node.js >= 22
- 開発時の pnpm は 12 系（CI も 12 系に固定している）

## インストール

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

## 基本的な使い方

```ts
import { listProjectedCrsFromProjWasm } from "@c4h/atlas";

const rows = await listProjectedCrsFromProjWasm({
  extent: { west: 135.4, south: 34.55, east: 135.65, north: 34.8 },
  area: "Japan",
  onshoreOnly: true,
});

console.log(rows.map((row) => row.id));
```

`transformLonLatArrayToProjected` は lon/lat（度・lon-lat 順）の点列を候補 CRS の投影座標へ
変換します。返り値は常に `[easting, northing]` 順で、入力と同数・同順の配列か `null` です。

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

console.log(projected); // [[easting, northing], [easting, northing]] または null
```

`null` は「業務的に変換不能」を意味します。空入力、入力または出力に非有限成分がある場合
（部分成功はしません）、および target の定義を PROJ が読めない・CRS でない・軸が east/north でない・
単位が metre でない（**単位換算はしません**）・地球の lon/lat から変換できない（月の CRS など）
場合に返します。`null` はこれら以外には使いません。
実装側の理由で変換できないとき（PROJ object を作れない、proj-wasm の呼び出しが失敗する。wasm の
メモリが尽きた場合を含む）は throw するので、変換できない target と取り違えることはありません。
入力は lon/lat の度数のみを受け付けます。

### 単位

座標は単位と組にして初めて意味を持ちます。`transformLonLatToCandidate` は同じ lon/lat（度）の
点列を変換し、点列とその単位を組にして `{ points, unit }` で返します。`unit` は `LinearUnit`
（`{ name, metresPerUnit }`。1 単位が何 metre か）です。

- CRS のとき: 単位は PROJ の軸情報から取ります。metre の CRS なら
  `{ name: "metre", metresPerUnit: 1 }`、フィートの CRS ならその名前と係数（たとえば `EPSG:2227`
  なら `{ name: "US survey foot", metresPerUnit: 1200 / 3937 }`）です。座標系が直交（Cartesian。
  軸が度の地理座標系は対象外）で、軸が east / north の 2 次元で、両軸の単位が同じ線形単位の CRS
  だけを変換し、それ以外の target は `null` です。
- custom / user の定義の pipeline（同梱の UTJCP 歴史的市区町村の格子など）のとき: 定義は
  「格子 → lon/lat（度）」の向きなので、点列は行の格子の単位（定義の `unit`）で返ります。同梱の
  3 つの zone は `{ name: "yard (Japan City Plans)", metresPerUnit: 0.9143985307444408 }` を
  持っています。`unit` の無い pipeline の行、`unit` が線形単位として不正な行（`name` が空、
  `metresPerUnit` が正の有限の number でない）は変換できず `null` になるので、pipeline を持つ
  user の定義ファイルには行ごとに使える `unit` を書いてください。
- `transformLonLatArrayToProjected` の契約は変わりません。同じ変換を使い、単位が metre のときだけ
  点列を返し、それ以外は `null` を返します。
- Atlas は単位換算をしません。点列は候補の単位のままで、換算や書き戻しは呼ぶ側の仕事です
  （この package の transformer を使うときは Teiresias が行います）。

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
console.log(converted?.points); // その単位の [[x, y]]。変換できなければ null
```

### Teiresias と組み合わせる

`createCandidateTransformer(rows)` は候補の行から、[`@c4h/teiresias`](https://github.com/code4history/Teiresias)
の `CandidateTransformer` と同じ形の関数を作ります。Atlas で引いた候補を、そのまま `estimateCrs`
で順位づけできます。Atlas は Teiresias に依存しません（型は形で合わせています）。
`geoBasis` が `{ kind: "lonlat_deg", axisOrder: "lon-lat" }` でないとき、および行に無い id のときは
`null` を返します。それ以外は、metre の候補なら plain な点列（`transformLonLatArrayToProjected` と
同じ点列）、別の単位の候補なら `{ points, unit }` を返します（throw もそのまま伝えます）。
Teiresias はこの結果の単位を使うので、歴史的市区町村の格子の点列も yard のまま順位づけと
書き出しができます。行は関数を作った時点で `unit` ごと写し取ります。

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

### 地球以外の天体の CRS

proj.db には地球以外の天体（月・火星など。`IAU_2015` の大半と `ESRI` の一部）の CRS もあり、
多くは範囲が全球です。`listProjectedCrsFromProjWasm` は既定でこれらを外します。変換は地球の
lon/lat から始まり、PROJ には別の天体への変換が無く、同梱の proj-wasm ではそのとき起きる例外が
積み重なると実行時が応答しなくなるためです。判定には proj.db が CRS ごとに持つ天体（楕円体の
`celestial_body`。PROJ が `celestialBodyName` として返す値）を使います。`IAU_2015` でも地球の行は
残します。外す行について PROJ object は作りません。

- 外した行は `onExcluded` に理由 `Not on the Earth (celestial body: <名前>)` で渡します
  （京都の範囲・`area` なしでは 2,046 行。結果は 2,213 行から 167 行になります）。
- 残したいとき（一覧を見るときなど）は `includeOtherCelestialBodies: true` を渡します。
  そうして得た行を、`transformLonLatArrayToProjected` にも、`createCandidateTransformer` を通して
  Teiresias の `estimateCrs` にも、まとめて渡さないでください。`estimateCrs` は渡された候補を全部変換
  するので、実行時が応答しなくなることがあり、変換に失敗した候補があれば推定全体が失敗になります。

### 同梱の proj-wasm で書き出せない行

proj.db の行の中には、同梱の proj-wasm で書き出すと例外になるものがあります。Atlas は実行時を
壊さないよう、その書き出しを避けます（一覧は proj-wasm の版ごとに実測しています）。

- PROJ 文字列にできない行（30 行。例: `EPSG:32600`・`ESRI:54051`）は検索結果から外します。
  `onExcluded` を渡すと、検索ごとに 1 回 `ProjectedCrsExclusion[]`（`{ id, name, reason }`）で、
  上の地球以外の天体の行といっしょに受け取れます。
- WKT2 にできない行（992 行。`IGNF` の全行と `IAU_2015` の一部）は `wkt2: null` で結果に残します。
  そのため `wkt2` は custom projection だけでなく proj.db の行でも `null` になりえます。

```ts
const rows = await listProjectedCrsFromProjWasm({
  extent,
  onExcluded: (excluded) => console.log(excluded.map(({ id, reason }) => `${id}: ${reason}`)),
});
```

1 つの process の中では、proj.db の一覧と行ごとの WKT2・PROJ 文字列を 1 回だけ作り、以後の検索で
使い回します。

### 通信と信頼できない入力

**PROJ と通信。** Atlas は既定では PROJ に通信をさせません。検索も変換もリクエストを出さず、同梱の
`proj.db` だけで計算します。

変換の中には、格子ファイル（測地系変換の格子）を使うと精度が上がるものがあります。PROJ に必要な
格子を取得させるには、ほかの Atlas の呼び出しより前に `enableNetwork: true` で実行時を起動します。

```ts
import { initializeProjWasmRuntime } from "@c4h/atlas";

await initializeProjWasmRuntime({ enableNetwork: true });
```

- このとき PROJ は、格子を使う変換を作るとき・最初に使うときに `https://cdn.proj.org`（PROJ
  プロジェクトの格子ファイルのサーバー。第三者）へリクエストを出します。求めるファイルの名前から、
  どの地域を扱っているかが相手に分かります。
- そのサーバーに届かないとき、PROJ はリクエストの失敗を待ってから格子なしで変換します。そのため
  同じ呼び出しでも、つながっているときと、いないときで結果が変わることがあります。既定（通信なし）
  では、結果は接続の状態に左右されません。
- 格子が無いとき、PROJ は `proj.db` にある中で最良の変換を使います。NAD27 / UTM zone 11N
  （`EPSG:26711`）のロサンゼルスでの実測では、2 つの結果の差は 1.5 m でした。
- この設定は process（またはページ）全体に効き、実行時を起動したときに決まります。後から違う値を
  求める呼び出しは throw します。

**定義の文字列。** `transformLonLatArrayToProjected`・`transformLonLatToCandidate`・
`createCandidateTransformer` に渡す行の `proj4` と、`userProjection` の行の `proj4`／`pipeline` は
PROJ に渡ります。定義は PROJ 文字列（CRS か pipeline）か WKT で書きます。PROJJSON は対象外です。
Atlas は、URL（`://`）かバックスラッシュを含む定義・`{` か `[` で始まる定義（PROJJSON）・16,384 文字を
超える定義・文字列でない定義を PROJ に渡しません。変換は `null` を返し、`userProjection` のファイルのそういう行は読み飛ばします。
定義が信頼できない相手から来る場合は、1 つの process が受け付ける定義の種類の数も制限してください
（下の既知の上限を参照）。

**`userProjection`。** この option は、追加の投影定義の JSON ファイルを指します。Atlas は指された
ものをそのまま読みます。固定の値か、確かめた値を渡してください。利用者が入力した文字列をそのまま
渡さないでください。

- 受け付けるのは `data:`・`file:`・`https:` の URL で、大きさは 8 MiB までです。`http:` は
  `localhost` と、ブラウザではページ自身の origin だけを受け付けます。素のパスはローカルの
  ファイルとして読みます。転送（リダイレクト）には従いません。
- ファイルは行の配列か、その配列を `projections` に持つ object です。行には `authority`・`code`・
  `name`（空でない文字列）、`bbox`（`west`・`south`・`east`・`north` が有限の数値）、`proj4` か
  `pipeline` が必要です。`areaName`・`deprecated`・`wkt2`・`isApproximate`・`source`・`unit` は
  省略できます。形の合わない行は読み飛ばします。
- 読めないファイル・JSON でないファイル・行の配列を持たないファイルでは、検索が throw します。
  メッセージには、資格情報・クエリ文字列・中身を除いたファイルの名前だけが入ります。

**`projWasmAssetBaseUrl`。** ブラウザでは、proj-wasm の実行時（worker の script と WebAssembly。
つまりコード）をこの URL から読み込みます。固定の値を使い、利用者の入力から決めないでください。
実行時を起動している間だけ、Atlas はページの `fetch` のうち `proj.db` と `proj.ini` への
リクエストをこの場所へ向けます。起動が終わると、ページの `fetch` は元に戻ります。

### proj-wasm 0.1.0-alpha8 の既知の上限

proj-wasm 0.1.0-alpha8 は PROJ object を解放してもメモリを全部は返さず、wasm のメモリは 2 GiB が
上限です。1 つの process で object を約 20 万個作るとメモリが尽きます。そこで Atlas は PROJ object を
作り直さずに使い回します。

- 検索は展開した行を使い回します（1 つの process で 4,000 回の検索を実測）。
- `transformLonLatArrayToProjected`（と `createCandidateTransformer` が作る関数）は target の CRS
  ごとに変換を 1 つ保持します（4,096 個まで。それを越えると最も前に使ったものから解放します）。
  そのため、同じ target への呼び出しを繰り返してもメモリは尽きません（1 つの process で 21 万回を実測）。

4,096 個を越える種類の target を回し続ける process だけが、object を作り直します。

target は定義の文字列で区別します。定義ごとに Atlas が覚えるもの（定義を読んだ結果・変換・「変換が
無い」という答え）は、直近に使った 4,096 個の定義の分だけ保持し、際限なく増えないようにしています。
外れた定義は、次に来たときに読み直します。それでも、新しい定義が来るたびに PROJ object を作るので、
違う定義を受け取り続ける process は、いずれ wasm のメモリを使い切ります（1 つの process で 11 万
種類の定義を流して、失敗が無いことを実測）。定義が外から来る場合は、1 つの process が受け付ける
定義の種類の数を制限してください。

メモリが尽きたときは、`null` ではなく throw します。そのときは process を作り直して（ページを開き直して）
ください。

## API

以下はすべて `@c4h/atlas` から export されます。

### 関数

| 名前 | 働き |
|---|---|
| `listProjectedCrsFromProjWasm(options)` | 適用範囲が `options.extent` を含む投影 CRS の候補を列挙します（基本的な使い方を参照）。戻り値は `ProjectedCrsInfo[]` です。 |
| `initializeProjWasmRuntime(options?)` | 同梱の proj-wasm を最初の検索より前に読み込みます。省略してよく、ほかの呼び出しが必要なときに読み込みます。`enableNetwork: true` で PROJ に格子ファイルを取得させます（通信と信頼できない入力を参照）。 |
| `transformLonLatArrayToProjected(target, points, options?)` | 経緯度（度・lon-lat 順）を 1 つの候補の `[easting, northing]` へ変換します（metre のときだけ点列を返します）。 |
| `transformLonLatToCandidate(target, points, options?)` | 経緯度（度・lon-lat 順）を 1 つの候補の座標へ変換し、線形単位といっしょに `{ points, unit }` で返します（単位を参照）。 |
| `createCandidateTransformer(rows, options?)` | Teiresias の `estimateCrs` に渡す `AtlasCandidateTransformer` を作ります（Teiresias と組み合わせるを参照）。 |
| `isProjectedPrjPath(pathname)` | 同梱の日本の WKT 集の `.prj` のパスが投影 CRS かどうかを返します。 |
| `inferDatumFamily(pathname)` | そのパスから測地系の系統（`CandidateDatumFamily`）を読みます。 |
| `inferKind(pathname)` | そのパスから投影の種類（`CandidateKind`）を読みます。 |
| `isScopeIncluded(kind, scope)` | `CandidateKind` が `CandidateSeedScope`（`"core"` か `"all"`）に入るかを返します。 |
| `inferWgsEquivalent(datumFamily)` | 旧日本測地系（Tokyo）のときだけ `false` を返します。 |
| `extractAuthorityIdFromWkt(wkt)` | WKT の最後の `ID["authority","code"]` を `CandidateAuthorityId` で返します。無ければ `undefined` です。 |
| `extractWktName(wkt)` | WKT の最上位の CRS の名前を返します。 |
| `inferPriority(kind)` | `CandidateKind` の並べ順の優先度を返します（大きいほど先）。 |
| `inferApproximateBbox(pathname, kind)` | おおよその `CandidateBbox` を返します（UTM はその帯、Web メルカトルは全球、ほかは日本）。 |
| `bboxToPolygonWkt(bbox)` | `CandidateBbox` を WKT の `POLYGON` にします。 |

### 型

| 名前 | 表すもの |
|---|---|
| `ProjectedCrsInfo` | 候補 1 件。`id`・`authority`・`code`・`name`・`areaName`・`deprecated`・`bbox`・`wkt2`・`proj4` と任意の詳細。custom / user の pipeline の行は格子の `unit` も持ちます。 |
| `LinearUnit` | 座標の線形単位 `{ name, metresPerUnit }`（1 単位が何 metre か）。 |
| `ProjectedCrsExclusion` | 検索から外した行と理由（`onExcluded` に渡ります）。 |
| `ListProjectedCrsFromProjWasmOptions` | `listProjectedCrsFromProjWasm` の option。 |
| `InitializeProjWasmRuntimeOptions` | `initializeProjWasmRuntime` の option（`projWasmAssetBaseUrl`・`enableNetwork`）。 |
| `TransformLonLatToProjectedOptions` | `transformLonLatArrayToProjected`・`transformLonLatToCandidate`・`createCandidateTransformer` の option。 |
| `AtlasCandidateTransformer` | `createCandidateTransformer` が返す変換関数。metre の候補なら plain な点列、別の単位の候補なら `{ points, unit }`、変換できなければ `null` を返します。 |
| `AtlasGeoBasisLike` | 変換関数が受け取る座標の基準（Teiresias の `GeoBasis` と互換）。 |
| `CandidateCrsExtent` | 経緯度の範囲 `{ west, south, east, north }`。 |
| `CandidateBbox` | 経緯度の外接矩形 `{ west, south, east, north }`。 |
| `CandidateAuthorityId` | `{ authority, code }`。 |
| `CandidateDatumFamily` | `"wgs84" \| "tokyo" \| "jgd2000" \| "jgd2011" \| "jgd2024"`。 |
| `CandidateKind` | `"web_mercator" \| "utm" \| "japan_plane_rectangular" \| "japan_land_area" \| "regional_map" \| "weather_map"`。 |
| `CandidateSeedScope` | `"core" \| "all"`。 |

## 開発

- `pnpm run dev`: ローカル demo site を起動
- `pnpm run build`: 公開 package を `dist/` に build
- `pnpm run build:demo`: GitHub Pages 用 demo を `dist-demo/` に build
- `pnpm run verify:demo`: GitHub Pages 用 artifact を build して検証
- `pnpm run test`: Vitest を実行

このリポジトリだけを単独で install するとき（より大きな pnpm workspace の外）は、先に CI の設定を
写してください: `cp ci/pnpm-workspace.ci.yaml pnpm-workspace.yaml && pnpm install --frozen-lockfile`。
写した `pnpm-workspace.yaml` は commit しないでください。

## Publish

`pnpm publish` 実行前に `prepublishOnly` で以下を確認します。

- `pnpm run test`
- `pnpm run typecheck`
- `pnpm run build`
- `pnpm run verify:demo`
- `pnpm run verify:packed-browser`

公開は GitHub Actions（`.github/workflows/publish.yml`）から行います。変更の記録は
[CHANGELOG.md](./CHANGELOG.md) にあります。

## Demo

- 入口ページ: `index.html`
- 実 demo: `demo/crs-candidate-lookup.html`
- benchmark のデモ: `demo/benchmark.html`（同じ地点列・同じ CRS で proj-wasm と proj4js を往復させ、時間・成功／失敗・往復誤差・2 つのエンジンの順方向の出力の差・失敗の理由を並べます。地点データとその出典は `demo/data/benchmark-places.provenance.json`）
- GitHub Pages: `https://code4history.github.io/Atlas/`

デモ画面には 4 つのプリセットがあり、ボタンの名前が条件と期待する結果を表します。

- `京都（VI 系・B 帯）`: 京都の範囲で検索し、VI 系（`EPSG:6674`）と B 帯（`UTJCP:ZONE-B`）が候補に出ます。
- `東京（VIII・IX 系・A 帯）`: 東京の範囲で検索し、VIII・IX 系と A 帯が候補に出ます。
- `カスタムなし（B 帯なし）`: 京都の範囲で、歴史グリッドの投影を含めずに検索します。B 帯は出ません。
- `地域で絞らない（世界）`: 京都の範囲で、地域を絞らずに検索します。日本以外の CRS も並びます。

プリセットを押すと、範囲の 4 隅にマーカーを置き、地図をその範囲へ合わせ、検索を 1 回だけ走らせ、名前に書いた行を選んで表の見える位置に出します。カスタムの行（歴史グリッド）は表の先頭に並びます。候補の行を選ぶと、その CRS の範囲を青い枠で地図に描き、枠が見切れていれば自動で表示範囲を合わせます。「選んだ CRS の範囲へ」「日本全体」のボタンでも表示範囲を変えられます。押したあとも、つまみ・地域の選択・地図操作はそのまま使えます。

## ライセンス

MIT License です。[LICENSE](./LICENSE) を参照してください。

npm のパッケージは proj-wasm の実行時ファイル（WebAssembly にした PROJ・`proj.db`・worker の script）も
再配布しています。それらの著作権表示は [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md) にあります。
