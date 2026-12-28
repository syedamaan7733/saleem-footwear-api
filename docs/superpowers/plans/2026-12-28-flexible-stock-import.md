# Flexible Stock Import Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let admins match Excel columns to stock fields, read Paragon and Walkaroo files, and update stock only on the product of the matching size.

**Architecture:** The parser takes an optional `settings` object and stays pure. The matcher becomes brand, then article, then size, then colour. Preview and apply share one `buildPlan` function, so they cannot disagree. Two small Mongo models remember layouts and choices.

**Tech Stack:** Node 24, Express 4, Mongoose 8, xlsx 0.18, Jest 30 + supertest + mongodb-memory-server; React 18, Vite 5, Chakra UI 2.

**Spec:** `docs/superpowers/specs/2026-12-28-flexible-stock-import-design.md`

## Global Constraints

- Work on branch `feat/flexible-stock-import` in both repos (`backend` from `saleemapi`, `frontend` from `master`). Never push or merge without the owner's say-so.
- No new dependencies. No writes to the production API or database during development.
- `/preview` and `/apply` must work with no `settings` field.
- Every stock-import route requires `authenticateUser, authorizePermission("admin")`.
- Apply re-reads the file; it never accepts a client-supplied result.
- Any unreadable row disables sweep and wrong-size removal for the whole upload.
- Sizes are stored as `6X10`. The in-stock threshold (`isCustomerInStock`) is unchanged.

## Review Focus

1. A blank quantity cell must be a skipped row (`bad-quantity`), not zero stock. (Task 1)
2. Short names such as `BX` and `WS` are two letters apart but different; the misspelling allowance applies only when both names have 5+ letters. (Task 3)
3. A close size with two same-size products split by colour must pick the colour owner, then ask for confirmation. (Task 2)
4. A mistaken remembered choice must be removable. (Tasks 5, 7)
5. A saved layout whose headers are absent from the new file must fall back to detection, not read wrong columns. (Task 5)

## File Structure

| File | Responsibility |
|---|---|
| `utils/closingStock/sizeRange.js` (modify) | Size reading and fit |
| `utils/closingStock/readDescription.js` (create) | Cell text to name, number, colour, size |
| `utils/closingStock/detectLayout.js` (create) | Sheets, headers, column guesses |
| `utils/closingStock/parseClosingStock.js` (modify) | Workbook to rows, using settings |
| `utils/closingStock/sharedNumbers.js` (create) | One number under different names |
| `utils/closingStock/matchRows.js` (modify) | Rows to products |
| `utils/closingStock/buildPlan.js` (create) | Full change list, no I/O |
| `utils/closingStock/importSettings.js` (create) | Validate, default and load settings and choices |
| `models/StockImportProfile.js`, `models/StockImportChoice.js` (create) | Remembered layouts and choices |
| `frontend/src/components/Authority/stockImport/*` (create) | New screen parts |

Shared shapes used throughout:

```js
// settings: columns are 0-based indexes, headerRow is a 0-based sheet row; "" = no heading
{ sheet: "MARG ERP 9+ Excel Report", headerRow: 7,
  columns: { article: 1, color: 1, size: 1, qty: 2 },
  headings: { "PARAGON POLYMERS": { brands: ["PARAGON"], articleMode: "number" } } } // or "name-number"
// row
{ lineNo, description, name, number, article, colorCode, size, qty, brandGroup }
// choices, keys built with choiceKey(...parts) = parts.map(normalise).join("|")
{ colors: { "PARAGON|BLU": "BLUE" }, closeSizes: { "<productId>|6X9": true },
  names: { "PARAGON|BLK EVA|1225": ["<productId>"] } } // [] = not in shop
```

---

### Task 1: Read any supported layout

**Files:**
- Create: `readDescription.js`, `detectLayout.js` in `utils/closingStock/`
- Modify: `utils/closingStock/sizeRange.js`, `utils/closingStock/parseClosingStock.js`
- Create: `tests/fixtures/closing-stock-paragon.xls` (copy of `C:\Users\acer\Downloads\PARAGON S.XLS`)
- Test: `tests/closingStock/{sizeRange,readDescription,detectLayout,parseClosingStock}.test.js`

**Interfaces (produces):**
- `parseSizes(text) -> Array<{lo, hi, descending, label}>`, `[]` when unreadable
- `sizeFit(rowSize, productSizes: string[]) -> "exact"|"close"|"none"`
- `readCells({article, color, size}, {shared: boolean, articleMode}) -> {name, number, article, colorCode, size} | {error: "no-size"|"no-article"|"no-color"}`
- `detectLayout(buffer) -> {sheets: [{name, rows}], sheet, headerRow, headers: string[], columns, isStandard}`; `columns` values may be `null`
- `parseClosingStock(buffer, settings?) -> {reportDate, brandGroups, rows, warnings, fileCheck: {printedTotal, sum, missingSerials}}`

- [ ] **Step 1: Write failing tests**

```js
// sizeRange
expect(sizeFit("6X10", ["6x10 "])).toBe("exact");
expect(sizeFit("6X9", ["6x10"])).toBe("close");
expect(sizeFit("6X110", ["6x10"])).toBe("close");
expect(sizeFit("8X11", ["6x10"])).toBe("none");
expect(sizeFit("2X5", ["6x10"])).toBe("none");
expect(sizeFit("12X1", ["6x10"])).toBe("none");
expect(sizeFit("12X1", ["12x1"])).toBe("exact");
expect(sizeFit("5X9", ["4x9-5x9"])).toBe("exact");
expect(parseSizes("PORI 23-24-26-28")).toEqual([]);

// readDescription: [text, mode, article, colour, size]
it.each([
  ["BLOT 3330 BLU                (6/10)", "number", "3330", "BLU", "6X10"],
  ["Blot 9764 N.BLU              6/11", "number", "9764", "N.BLU", "6X11"],
  ["VERTEX 6694 BRN              (11/12", "number", "6694", "BRN", "11X12"],
  ["VERTEX XP 660012 BRN         (6/10)", "number", "660012", "BRN", "6X10"],
  ["P-TOES 2148 OLV              (12X1)", "number", "2148", "OLV", "12X1"],
  ["BX1669 BLK (6X10)", "name-number", "BX1669", "BLK", "6X10"],
  ["W 5687 SBRN (R) (6X10)", "name-number", "W5687", "SBRN", "6X10"],
])("reads %s", (text, articleMode, article, colorCode, size) => {
  expect(readCells({ article: text, color: text, size: text }, { shared: true, articleMode }))
    .toMatchObject({ article, colorCode, size });
});
// errors: "4610 BLK" -> no-size, "BLK (6X10)" -> no-article, "4610 (6X10)" -> no-color

// parseClosingStock, Paragon fixture, articleMode "number"
expect(out.rows).toHaveLength(447);
expect(out.warnings.filter((w) => w.type === "unparseable-row")).toHaveLength(0);
expect(out.fileCheck).toMatchObject({ printedTotal: 15950, sum: 16024 });
expect(out.fileCheck.missingSerials).toHaveLength(11);
```

Also test: a sheet with headers `Item, Shade, Size Run, Pairs` and no serial column, using explicit
settings, reads article/colour/size/qty from separate columns; a blank quantity gives a warning with
`cause: "bad-quantity"` and no row; `detectLayout` on both fixtures returns `headerRow` 7 and
`isStandard: true`.

- [ ] **Step 2:** Run `npx jest tests/closingStock`. Expected: new tests FAIL, old tests pass.
- [ ] **Step 3: Implement.** Decisions:
  - Sizes: collect every `\d+\s*x\s*\d+` (any case); if none, accept one whole-text `\d+\s*[-/]\s*\d+`.
  - Description size: trailing `\(?\s*(\d+)\s*[xX/-]\s*(\d+)\s*\)?$`. Size is removed before article and colour are read.
  - `close` means one range contains the other; a descending size is only ever `exact` or `none`.
  - Header guess scans the first 40 rows. Words: article `description|item|article|product`, colour `colou?r|shade`, size `size`, quantity `stock|qty|quantity|pairs`. Without settings, only the standard header is accepted; otherwise keep today's `closing stock` error.
  - Data rows: if the header has a serial column (`S.No.`), rows with a numeric serial; otherwise rows with article and quantity text. Always ignore repeated headers and article text starting `TOTAL`.
  - Unreadable warnings keep `type: "unparseable-row"` and gain `cause` and `lineNo`.
- [ ] **Step 4:** Run `npx jest tests/closingStock/{sizeRange,readDescription,detectLayout,parseClosingStock}.test.js`. Expected: PASS, including Walkaroo's 193 rows.
- [ ] **Step 5:** Commit `feat(stock-import): read more size formats and custom columns`.

### Task 2: Size decides the product

**Files:** Modify `utils/closingStock/matchRows.js`, `utils/closingStock/resolveColor.js`; test `tests/closingStock/matchRows.test.js`, `resolveColor.test.js`.

**Interfaces:**
- Consumes: `sizeFit`.
- Produces: `matchRows(rows, products, {headings, choices}) -> {matched, unmatchedArticles, unresolvedColors, blockedRows, closeSizes, sizeNotInShop, sweepable, warnings}`. `headings` omitted means no brand limit.
  - `closeSizes`: `{productId, article, colorCode, fileSize, productSizes, qty, lineNo, confirmed: false}`
  - `sizeNotInShop`: `{article, colorCode, size, qty, lineNo, brandGroup, shopSizes}`
- `resolveColor(code, keys, remembered?)`: order is direct, remembered, alias, decomposition.
- `choiceKey(...parts)` exported from `utils/closingStock/choiceKey.js`.

- [ ] **Step 1: Write failing tests**

```js
const big = prod({ id: "big", article: "100", sizes: ["6x9"], colors: { BRN: [] } });
const small = prod({ id: "small", article: "100", sizes: ["1x3"], colors: { BRN: [] } });
const brown = (size, qty, lineNo = 1) => row({ lineNo, article: "100", colorCode: "BRN", size, qty });

it("puts 6X9 only on the 6x9 product", () => {
  const out = matchRows([brown("6X9", 300)], [big, small]);
  expect(out.matched.map((m) => [m.productId, m.qty])).toEqual([["big", 300]]);
});
it("never uses colour to override size", () => {
  const out = matchRows([brown("6X9", 300)], [small]);
  expect(out.matched).toEqual([]);
  expect(out.sizeNotInShop[0]).toMatchObject({ size: "6X9", qty: 300, shopSizes: ["1x3"] });
});
it("holds a close size until confirmed", () => {
  const men = prod({ id: "men", article: "100", sizes: ["6x10"], colors: { BRN: [] } });
  const held = matchRows([brown("6X9", 9)], [men]);
  expect(held.matched).toEqual([]);
  expect(held.closeSizes).toHaveLength(1);
  expect([...held.sweepable]).toEqual([]);
  const ok = matchRows([brown("6X9", 9)], [men], { choices: { closeSizes: { "men|6X9": true } } });
  expect(ok.matched[0]).toMatchObject({ productId: "men", qty: 9 });
});
it("a size the shop lacks does not block clearing the article's other product", () => {
  const out = matchRows([brown("6X9", 300, 1), brown("11X12", 5, 2)], [big]);
  expect([...out.sweepable]).toEqual(["big"]);
});
it("stays inside the heading's brands", () => {
  const other = prod({ id: "o", article: "100", brand: "AJANTA", sizes: ["6x9"], colors: { BRN: [] } });
  const out = matchRows([row({ article: "100", colorCode: "BRN", size: "6X9", qty: 1, brandGroup: "PARAGON POLYMERS" })],
    [other], { headings: { "PARAGON POLYMERS": { brands: ["PARAGON "] } } });
  expect(out.matched).toEqual([]);
  expect(out.unmatchedArticles).toHaveLength(1);
});
```

Also test: two `6x10` products, one owning BRN, plus a 6X9 BRN row gives one `closeSizes` entry for
the owner; remembered `BLU` to `BLUE` resolves only when the product has `BLUE`, and a direct `BLU` still wins.

- [ ] **Step 2:** Run `npx jest tests/closingStock/matchRows.test.js tests/closingStock/resolveColor.test.js`. Expected: new tests FAIL.
- [ ] **Step 3: Implement.** Candidate order: brand, article, then `exact` products, else `close` products. More than one: keep the single colour owner; no owner gives `unresolvedColors`; two or more owners give `blockedRows`. Colour is resolved before a close size is listed. `sizeNotInShop` rows are left out of the per-article counts. Remove the colour fallback, the `no-size-overlap` warning and the `brand-mismatch` warning.
- [ ] **Step 4:** Update old tests that pinned the removed behaviour (colour fallback, `no-size-overlap`, brand mismatch, `6X9` on `6x10` summing, `7X10` on `6x10`, REVIEW FOCUS 2 and 3) to the new lists. List each changed test in the commit body. Run `npx jest tests/closingStock`. Expected: PASS.
- [ ] **Step 5:** Commit `fix(stock-import): never place stock on a product of another size`.

### Task 3: Shared article numbers

**Files:** Create `utils/closingStock/sharedNumbers.js`; modify `matchRows.js`; test `tests/closingStock/sharedNumbers.test.js`.

**Interfaces (produces):**
- `findSharedNumbers(rows, products, {headings, choices}) -> [{brand, number, names: [{names: string[], productIds: string[]|null, rows}], candidates: [{productId, article, sizes}]}]`; `null` means unanswered
- `matchRows` output gains `sharedNumbers`

- [ ] **Step 1: Write failing tests** with these assertions:
  - `BLK EVA 1225` and `PARALITE 1225`, product `1225` in shop, no choice: one entry with two name groups, both `productIds: null`; nothing matched; product not sweepable.
  - Same with choices `PARALITE -> ["p1"]`, `BLK EVA -> []`: only the PARALITE quantity reaches `p1`; BLK EVA is in `unmatchedArticles` with article `BLK EVA 1225`; `p1` is sweepable; the entry is still returned so it can be changed.
  - `PARAGON SANDAL`/`PARAGON SANDEL` and `VERETX`/`VERTEX`: no entry.
  - `BX 100`/`WS 100`: one entry.
  - Number not in the shop, or `articleMode: "name-number"`: no entry.
- [ ] **Step 2:** Run `npx jest tests/closingStock/sharedNumbers.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.** Compare uppercase, whitespace-collapsed names; group when edit distance is 2 or less and both have 5+ letters, else only when equal. Move `editDistance` to its own file and reuse it.
- [ ] **Step 4:** Run `npx jest tests/closingStock`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(stock-import): ask when one number has two names`.

### Task 4: One plan for preview and apply, with wrong-size removal

**Files:** Create `utils/closingStock/buildPlan.js`; modify `controllers/stockImportController.js`, `models/StockImportRun.js`; test `tests/closingStock/buildPlan.test.js`, existing `tests/stockImport*.test.js`.

**Interfaces (produces):** `buildPlan({parsed, products, settings, choices}) -> {changes, bulkOps, counts, sweepSkipped, sharedNumbers, closeSizes, sizeNotInShop, unmatchedArticles, unresolvedColors, blockedRows, warnings, fileCheck}`. Each change has `reason: "row"|"sweep"|"wrong-size"`. Pure.

- [ ] **Step 1: Write failing tests**
  - A 6x9 product whose GRY holds `6X9=10` and `2X5=144` (qty 154), file lists the article only as 2X5: one `wrong-size` change, after qty 10, sizes only `6X9`.
  - The same with any unreadable row in the file: no changes, `sweepSkipped: true`.
  - No removal when the article is absent from the file, its number is an unanswered shared number, the product size is unreadable, or the colour has no size entries.
  - Stored `6X9` on a `6x10` product is kept.
  - API: preview then apply on the Walkaroo fixture report the same changes; applying twice leaves identical `colorsStock`.
- [ ] **Step 2:** Run `npx jest tests/closingStock/buildPlan.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.** Move the change-building loop out of `applyStockImport`; both handlers call `buildPlan`. Keep colour order equal to `Object.keys(colors)` and the pending/applied/failed run handling. Preview still returns `changes` (reason `row`) and `sweep` separately, plus `wrongSize`. Apply returns all changes in `changes`. Add `wrong-size` to the run's reason enum, `wrongSize`, `closeSizes`, `sizeNotInShop` and `sharedNumbers` to its counts, and a `settings` Mixed field.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit `refactor(stock-import): share one plan between preview and apply`.

### Task 5: Settings, remembered choices and routes

**Files:** Create both models and `importSettings.js`; modify controller and `routes` stock-import file; test `tests/stockImportSettings.test.js`.

**Interfaces (produces):**
- `StockImportProfile {headingKey (unique), brands, columnHeaders: {article, color, size, qty}, articleMode}`: columns saved by header text, not position
- `StockImportChoice {kind: "color"|"closeSize"|"name", key, value}`, unique on `kind + key`
- `POST /inspect` (file, `settings?`) -> `{sheets, headers, headings, settings, shopBrands, sample, readCount, rowCount, matchedRows}`; `sample` holds up to 10 rows, failed ones first, each `{description, article, colorCode, size, qty, error, inShop}`
- `PUT /profiles` `{settings, headers}`; `PUT /choices` `{choices: [{kind, key parts, value}]}`, where `value: null` deletes
- Preview also returns `remembered: [{kind, key, value}]` used by this file

- [ ] **Step 1: Write failing API tests**
  - Each new route rejects a request with no token (401 or 403).
  - Inspect on the Paragon fixture, with shop products `3330` (brands `PARAGON` and `PARAGON `), suggests brand PARAGON and `articleMode: "number"`, and reads 447 of 447.
  - Inspect on the Walkaroo fixture with product `W5687` suggests `name-number`.
  - Preview with a column outside the sheet, an unknown sheet, or an unknown brand returns 400; malformed `settings` JSON returns 400.
  - Saved profile is reused by the next inspect; when its headers are missing, detection is used instead.
  - Saved colour choice `BLU -> BLUE` resolves in the next preview and appears in `remembered`; `value: null` removes it.
  - Preview with no settings on the Paragon fixture reads 447 rows.
- [ ] **Step 2:** Run `npx jest tests/stockImportSettings.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.** Order: sent settings, saved profile, detected defaults. Suggested brands: shop brands whose first word equals the heading's first word, case-insensitive. No suggestion means that heading matches nothing. Mode default: whichever matches more rows; tie gives `name-number`. Inspect accepts guessed headers; preview and apply without settings accept only a saved profile or the standard header.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(stock-import): add column matching settings and remembered choices`.

### Task 6: Match columns screen

**Files:**
- Create in `frontend/src/components/Authority/stockImport/`: `api.js`, `MatchColumns.jsx`
- Modify: `StockImport.jsx`, `frontend/src/context/url*` (read `import.meta.env.VITE_API_URL`, default unchanged)

**Interfaces (produces):** `api.js` exports `inspectFile(file, settings?)`, `previewFile(file, settings)`, `applyFile(file, settings)`, `saveProfile(settings, headers)`, `saveChoices(choices)`. `<MatchColumns file inspection onChange onContinue isBusy />`.

- [ ] **Step 1:** Record the baseline: `npm run build` passes; save `npx eslint src/components/Authority --ext js,jsx` output.
- [ ] **Step 2:** Build the screen from spec section 5.1. Choosing a file runs inspect. Every change re-inspects after 400 ms, and a late response never overwrites a newer one. Fixed copy: title "Match columns", options "Number only" and "Name + number", checkbox "Remember for this heading", button "Continue". Show "Header row" 1-based. Continue is disabled until every field and each heading's brand are set.
- [ ] **Step 3:** Continue saves the profile if ticked, then previews. Preview gets a "Change column matching" button that returns with settings intact. Apply sends the settings used for the visible preview. Fix the file input's `xlsx` accept value to `.xlsx`.
- [ ] **Step 4:** Run `npm run build` and the same eslint command. Expected: build passes, no new lint errors.
- [ ] **Step 5:** Commit `feat(stock-import): add match columns step`.

### Task 7: Preview lists and actions

**Files:** Create `SkippedRows.jsx`, `SizeLists.jsx`, `SharedNumbers.jsx`, `RememberedChoices.jsx` in the same folder; modify `StockImport.jsx`.

- [ ] **Step 1:** Add the sections, each hidden when empty except where noted:
  - **Skipped rows:** grouped by cause with counts, row number and original text, and a "Change column matching" link. Always shown.
  - **Close sizes:** file size, product size, quantity; "Confirm" and "Confirm all".
  - **Size not in shop:** spec 5.5 columns; "Create product" with brand, article, colour and size filled.
  - **Shared numbers:** per name, a multi-select of products plus "Not in shop".
  - **Wrong-size stock to remove:** product, colour, sizes removed, quantity before and after.
  - **Remembered matches used:** each with "Undo".
  - **File check:** notice when total or serials differ.
- [ ] **Step 2:** Add "Same as" to unresolved colours, listing the product's colours. Saving any choice re-runs the preview with the same settings; a failed save leaves the preview untouched and shows an error toast.
- [ ] **Step 3:** Count close sizes and unanswered shared numbers in "Needs you". Remove UI for the dropped `no-size-overlap` and `brand-mismatch` warnings. Show wrong-size changes in the applied view with label "Wrong size removed".
- [ ] **Step 4:** Run build and eslint as in Task 6. Expected: no new errors.
- [ ] **Step 5:** Commit `feat(stock-import): show sizes, skipped rows and remembered matches`.

### Task 8: End-to-end check

- [ ] **Step 1:** Start the API against mongodb-memory-server seeded with a copy of the public product list (GET only) and a test admin; start Vite with `VITE_API_URL` set to it. Seed script stays in the scratchpad.
- [ ] **Step 2:** In the browser, import the Paragon file: 447 of 447 read; confirm a close size; answer 1225 if shown; match `BLU` to `BLUE`; apply; re-upload and confirm choices are remembered.
- [ ] **Step 3:** Import the Walkaroo fixture. Write a before/after list of rows that matched under the old rules but no longer do, for the owner to review before release.
- [ ] **Step 4:** Confirm in the seeded database that no newly written size entry has `sizeFit` of `none` for its product.
- [ ] **Step 5:** Run `npm test` in backend and `npm run build` in frontend. Expected: both pass.
