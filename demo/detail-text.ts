/** The WKT block of the candidate detail. */
export function wktText(row: { wkt2: string | null; definitionType?: string }): string {
  if (row.wkt2) return row.wkt2;
  if (row.definitionType === "custom" || row.definitionType === "user") {
    return `この ${row.definitionType} 投影には WKT2 定義がありません。`;
  }
  return "この proj.db の行は、同梱の proj-wasm ランタイムで WKT2 を作れません。";
}
