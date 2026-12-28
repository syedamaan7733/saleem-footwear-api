const { readCells } = require("../../utils/closingStock/readDescription");

const shared = (text, articleMode) =>
  readCells({ article: text, color: text, size: text }, { columns: { article: 1, color: 1, size: 1 }, articleMode });

describe("one description column", () => {
  it.each([
    ["BLOT 3330 BLU                (6/10)", "number", "3330", "BLU", "6X10"],
    ["Blot 9764 N.BLU              6/11", "number", "9764", "N.BLU", "6X11"],
    ["VERTEX 6694 BRN              (11/12", "number", "6694", "BRN", "11X12"],
    ["VERTEX XP 660012 BRN         (6/10)", "number", "660012", "BRN", "6X10"],
    ["P-TOES 2148 OLV              (12X1)", "number", "2148", "OLV", "12X1"],
    ["Fender 3 BGE                 5/10", "number", "3", "BGE", "5X10"],
    ["VERTEX 7053 PW GRN           (4/7)", "number", "7053", "PW GRN", "4X7"],
    ["PARALITE 1225 BRN (BK EVA)   (6/10)", "number", "1225", "BRN (BK EVA)", "6X10"],
    ["BX1669 BLK (6X10)", "name-number", "BX1669", "BLK", "6X10"],
    ["BLOT 3330 BLU (6/10)", "name-number", "BLOT3330", "BLU", "6X10"],
    ["W 5687 SBRN (R) (6X10)", "name-number", "W5687", "SBRN", "6X10"],
    ["BX 851 KIDS GRN (B) (8X10)", "name-number", "BX851", "KIDS GRN", "8X10"],
    ["FGB 48001 GGOL(BX) (6X10)", "name-number", "FGB48001", "GGOL", "6X10"],
  ])("reads %s", (text, mode, article, colorCode, size) =>
    expect(shared(text, mode)).toMatchObject({ article, colorCode, size }));

  it("keeps the name so shared numbers can be told apart", () =>
    expect(shared("BLK EVA 1225 BLK (6/10)", "number")).toMatchObject({ name: "BLK EVA", number: "1225" }));

  it.each([
    ["4610 BLK", "no-size"],
    ["BLK (6X10)", "no-article"],
    ["4610 (6X10)", "no-color"],
  ])("explains why %s cannot be read", (text, error) => expect(shared(text, "number")).toEqual({ error }));
});

describe("separate columns", () => {
  const read = (article, color, size, articleMode = "name-number") =>
    readCells({ article, color, size }, { columns: { article: 0, color: 1, size: 2 }, articleMode });

  it("reads each cell on its own", () =>
    expect(read("BLOT 3330", "N.BLU", "6/10", "number")).toMatchObject({ article: "3330", name: "BLOT", colorCode: "N.BLU", size: "6X10" }));
  it("accepts a numeric article cell", () =>
    expect(read(3330, "BLU", "6-10")).toMatchObject({ article: "3330" }));
  it("accepts an article with no number when using the full name", () =>
    expect(read("FITNESS", "BLU", "6x9")).toMatchObject({ article: "FITNESS" }));
  it("keeps text after the number in an article cell", () =>
    expect(read("AB 12 PRO", "BLU", "6x9")).toMatchObject({ article: "AB12PRO" }));
  it("reports empty cells", () => {
    expect(read("3330", "", "6x9")).toEqual({ error: "no-color" });
    expect(read("3330", "BLU", "")).toEqual({ error: "no-size" });
    expect(read("", "BLU", "6x9")).toEqual({ error: "no-article" });
  });
});

it("handles colour and size sharing a column apart from the article", () =>
  expect(readCells({ article: "BLOT 3330", color: "BLU (6/10)", size: "BLU (6/10)" },
    { columns: { article: 0, color: 1, size: 1 }, articleMode: "number" }))
    .toMatchObject({ article: "3330", colorCode: "BLU", size: "6X10" }));
