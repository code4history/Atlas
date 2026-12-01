import { describe, expect, it } from "vitest";

import { wktText } from "../demo/detail-text.ts";

describe("demo detail: WKT text", () => {
  it("shows the WKT2 text when the row has one", () => {
    expect(wktText({ wkt2: "PROJCRS[...]", definitionType: "projdb" })).toBe("PROJCRS[...]");
  });

  it("explains a missing WKT2 for a custom projection", () => {
    expect(wktText({ wkt2: null, definitionType: "custom" })).toBe("この custom 投影には WKT2 定義がありません。");
    expect(wktText({ wkt2: null, definitionType: "user" })).toBe("この user 投影には WKT2 定義がありません。");
  });

  it("does not call a proj.db row a custom projection when its WKT2 cannot be produced", () => {
    const text = wktText({ wkt2: null, definitionType: "projdb" });
    expect(text).not.toContain("custom");
    expect(text).toBe("この proj.db の行は、同梱の proj-wasm ランタイムで WKT2 を作れません。");
  });
});
