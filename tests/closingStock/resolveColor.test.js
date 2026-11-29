const resolveColor = require("../../utils/closingStock/resolveColor");

describe("resolveColor", () => {
  it("matches directly, ignoring case and punctuation", () => {
    expect(resolveColor("N.BLU", ["NBLU", "BRN"])).toMatchObject({ key: "NBLU", via: "direct" });
  });

  it("matches through the alias table", () => {
    expect(resolveColor("CML", ["CAMEL", "OLV"])).toMatchObject({ key: "CAMEL", via: "alias" });
  });

  it.each([
    ["BKGY", "BLK GRY"],
    ["WTGY", "WHITE GRY"],
    ["KHTN", "KHAKI TAN"],
    ["GGOL", "GREIGE OLV"],
    ["OLBK", "OLV BLK"],
  ])("decomposes %s into %s", (code, key) => {
    expect(resolveColor(code, [key, "BRN"])).toMatchObject({ key, via: "decomposition" });
  });

  it("returns suggestions rather than guessing when nothing resolves", () => {
    const out = resolveColor("LNXBRN", ["LINX BRN", "SBRN"]);
    expect(out.key).toBeNull();
    expect(out.suggestions).toContain("LINX BRN");
  });

  it("never returns a key that is not among the candidates", () => {
    expect(resolveColor("CML", ["BLK", "OLV"]).key).toBeNull();
  });
});
