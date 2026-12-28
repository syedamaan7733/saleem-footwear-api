# Flexible Stock Import with Size-Safe Matching: Design

**Date:** 2026-12-28
**Repos affected:** `backend` (API), `frontend` (website admin screen)
**Status:** Approved 2026-12-28

Items marked **(call)** are the author's proposals, not the owner's stated decisions.

## 1. Intent

Admins upload MARG closing-stock files to update shop stock. The importer accepts
one fixed layout and one way of writing a description, so a Paragon file had 437 of
447 rows skipped. The owner wants the admin to match file columns to fields by hand,
making the import less rigid and more usable.

The owner also requires stock to be size-specific: 300 pcs of brown 6x9 must not
affect the brown 1x3 product at all.

## 2. Evidence (28 Dec 2026, file `PARAGON S.XLS`, live public catalogue)

- Headers are the standard four. Failures come from sizes written `(6/10)` or bare
  `6/10`, one missing bracket (`(11/12`), and names such as `VERTEX XP`, `P-TOES`, `Blot`.
- The file says `BLOT 3330`; the shop article is `3330`. Name + number matches 0 rows;
  number only matches 107 under today's size rules (fewer once sizes are strict).
- `1225` is both `BLK EVA` and `PARALITE`. Other repeated numbers are just misspellings
  (`SANDAL`/`SANDEL`, `VERETX`/`VERTEX`).
- When no product has a row's size, `matchRows` falls back to colour and picks a
  wrong-size product. 17 stored size entries do not fit their product's size, e.g.
  BETA06 (6X9) holds 144 of GRY 2X5.
- `12X1` (kids' 12, 13, 1) is read as 1 to 12, so it overlaps nearly every adult size.
- The file prints TOTAL 15,950, its rows add to 16,024, and 11 serial numbers are absent.

## 3. Goals, non-goals, anti-goals

**Goals:** manual matching with good defaults; Walkaroo and Paragon both work; stock
lands only on the product of that size; every skipped row is explained; choices are remembered.

**Non-goals:** creating missing products in bulk; changing the in-stock threshold;
mobile app changes; a spreadsheet editor.

**Anti-goals:** a guess silently changing stock; one brand's file changing another
brand's product; the Walkaroo import getting slower or worse.

## 4. Approaches

- **A. Matching screen with smart defaults (chosen by the owner).** One extra step;
  handles new layouts without code changes.
- **B. Automatic only.** Smallest, but each new format needs a code change.
- **C. Editable grid.** Most flexible, but slow and repeated on every upload.

## 5. Flow

Upload -> **Match columns** -> Preview -> Apply.

### 5.1 Match columns screen

```
Sheet [MARG ERP 9+ Excel Report v]   Header row [8 v]

Heading in file        Shop brand(s)
PARAGON POLYMERS   ->  [PARAGON x] [+]

Article   [Description v]  use (•) number only  ( ) name + number
Colour    [Description v]
Size      [Description v]
Quantity  [Total Stock v]

BLOT 3330 BLU (6/10)  ->  3330 | BLU | 6X10 | 26   in shop
447 of 447 rows read
[x] Remember for this heading      [Continue]
```

- Each field may use the shared Description column or its own column.
- A heading can map to several shop brands, because Walkaroo files may include EEKEN
  products **(call)**. Brands are compared trimmed and case-insensitively (`PARAGON `, `WalkaroO`).
- Files with no heading ask for the brand once for the whole file **(call)**.
- Defaults: saved choice, else recognised headers, else a guess from header words.
  Article mode defaults to whichever option matches more shop articles **(call)**.
- The sample shows about 10 rows, including ones that fail, and updates on each change.
- Continue stays disabled until article, colour, size, quantity and brand are set.

### 5.2 Reading rows

- Sizes: `X`, `x`, `/` or `-` between numbers, with or without brackets, tolerating one
  missing bracket. Stored as `6X10`.
- Article: name is everything before the first number; colour is what follows it.
  Joined forms (`BX1669`) are accepted. Existing `(R) (B) (+) (BX)` marker stripping stays.
- With custom layouts, a data row is any row below the header with an article and a
  quantity. TOTAL, repeated page headers and advert lines are ignored.
- Dash as zero and negative-quantity warnings are unchanged.

### 5.3 Matching rules, in order

1. **Brand:** only products in the heading's chosen brands.
2. **Article:** normalised equality.
3. **Size:**
   - exact size match wins;
   - otherwise, if one range sits fully inside the other (`6X9` in `6x10`) and exactly one
     product qualifies, the row is a **close size**. It changes nothing until the admin
     confirms it, singly or with "Confirm all" **(call)**. Confirmed pairs (product, file
     size) are remembered. This also catches typos such as `6X110`;
   - partial overlap (`8X11` against `6x10`) or no overlap is not a match;
   - a descending size (`12X1`) matches only the identical size;
   - catalogue values such as `4x9-5x9` count as two ranges.
4. **Colour:** resolved only within the size-matched product. Colour may break a tie
   between products of the same size, and never overrides size.

Rows whose size no product has go to a new **Size not in shop** list. Their quantity is
never added to any product.
When one product has several sizes, its colour total is the sum and each size keeps its own quantity.

### 5.4 Clearing colours missing from the file

- Any unreadable row still disables all clearing, as today. Ignoring a row does not lift this **(call)**.
- A "size not in shop" row does not block clearing for the article's other products, since
  it says nothing about them **(call)**.
- Unresolved colours, blocked rows, unconfirmed close sizes and unanswered shared-number
  conflicts still block clearing for their article.
- **Wrong-size stock already stored:** for products whose article is in the file, stored size
  entries that neither fit the product's size (exact or containment) nor were confirmed
  are removed, and the colour total is recalculated from the rest. Entries of the right size are kept. This runs
  even if no row matched the product, is listed separately in the preview, and is skipped
  when the product's own size cannot be read, or when any row is unreadable **(call)**.
  Entries whose article is not in the file stay until a file mentions it.

### 5.5 Preview additions

- **Skipped rows:** original text, row number, grouped by cause (no size, no article
  number, no colour, bad quantity), with a link back to Match columns.
- **Size not in shop:** article, colour, size, quantity, existing sizes, and "Create
  product" with the size pre-filled.
- **Shared numbers:** if a shop article appears under clearly different names
  (`BLK EVA`/`PARALITE`), nothing is applied for it until the admin assigns each name to a
  shop product or to "Not in shop". "Not in shop" rows are listed with "Create product"
  and no longer block clearing. Stored as brand + name + number to product **(call)**.
  Names within two letters of each other count as the same **(call)**.
- **Colours:** besides today's Resolve colour action, "Same as [BLUE v]", remembered per brand.
- **File check:** a notice, not a block, when TOTAL differs from the sum or serials are missing **(call)**.

## 6. Technical shape

- `POST /stock-import/inspect`: file and optional settings in; sheets, headers, headings,
  suggested or saved settings, sample rows and read counts out. Writes nothing.
- `/preview` and `/apply` accept an optional `settings` JSON field beside the file. Without
  it, saved or default settings apply, so existing callers keep working.
- Apply still re-reads the file and never trusts a client-supplied result.
- `settings` is validated on the server; bad columns or brands return 400.
- New model `StockImportProfile`, keyed by normalised heading: brands, columns, article
  mode. Admin only. Saved on Continue when Remember is ticked.
- New model `StockImportChoice`, keyed by normalised shop brand: colour matches,
  shared-number choices, confirmed close sizes. Saved when made.
- `StockImportRun` also records the settings used.
- Parser and matcher stay pure functions. The screen moves into its own component, as
  `StockImport.jsx` is already 1,180 lines.

## 7. Acceptance

- Existing Walkaroo fixture: 193 rows, same values. Any match lost to the strict size
  rule is listed and reviewed before release.
- Paragon-format fixture: every row read, 0 skipped.
- 6X9 brown 300 with products 6x9 and 1x3: only 6x9 changes. With only a 1x3 product:
  the 300 is not added anywhere and the row is listed under Size not in shop.
- A 6x9 product holding a stored 2X5 entry loses only that entry when its article is in the file.
- An unconfirmed close size changes nothing; once confirmed, the next import applies it.
- `12X1` and `2X5` never reach a `6x10` product.
- Applying the same file twice gives the same stock.
- A Paragon `3330` cannot change another brand's `3330`.
- A file with renamed headers and separate article, colour and size columns imports.

## 8. Left to the builder

Component layout, wording of minor messages, header guess words, internal function names.
