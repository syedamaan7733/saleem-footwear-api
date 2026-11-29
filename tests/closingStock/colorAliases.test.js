const { COLOR_ALIASES, COLOR_TOKENS } = require("../../utils/closingStock/colorAliases");

describe("colorAliases", () => {
  it("seeds only confident aliases", () => {
    expect(COLOR_ALIASES.CML).toBe("CAMEL");
    expect(COLOR_ALIASES.TFE).toBe("TOFFEE");
    expect(COLOR_ALIASES.BRN).toBeUndefined();
    expect(COLOR_ALIASES.GYBL).toBeUndefined();
    expect(COLOR_ALIASES.BLGY).toBeUndefined();
    expect(COLOR_ALIASES.DGBR).toBeUndefined();
  });

  it("provides decomposition tokens", () => {
    expect(COLOR_TOKENS.BK).toBe("BLK");
    expect(COLOR_TOKENS.GY).toBe("GRY");
  });
});
