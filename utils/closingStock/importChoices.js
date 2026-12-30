const { normalizeText, choiceKey, closeSizeKey } = require("./choiceKey");
const { sizeLabel } = require("./sizeRange");

const MAX_CHOICES = 1000;
const MAX_TEXT = 200;
const PRODUCT_ID_RE = /^[a-f0-9]{24}$/i;

function text(value, name) {
  if (typeof value !== "string" || value.length > MAX_TEXT) {
    throw new Error(`"${name}" must be text.`);
  }
  return normalizeText(value);
}

function productId(value) {
  if (typeof value !== "string" || !PRODUCT_ID_RE.test(value)) {
    throw new Error("That product id is not valid.");
  }
  return value;
}

const KINDS = {
  color: {
    group: "colors",
    read({ brand, code }) {
      const parts = { brand: text(brand, "brand"), code: text(code, "code") };
      return { parts, key: choiceKey(parts.brand, parts.code) };
    },
    isValue: (value) => typeof value === "string" && value !== "" && value.length <= MAX_TEXT,
  },
  closeSize: {
    group: "closeSizes",
    read({ productId: id, size }) {
      const parts = { productId: productId(id), size: sizeLabel(text(size, "size")) };
      if (!parts.size) throw new Error("That size is not valid.");
      return { parts, key: closeSizeKey(parts.productId, parts.size) };
    },
    isValue: (value) => value === true,
  },
  name: {
    group: "names",
    read({ brand, name, number }) {
      const parts = {
        brand: text(brand, "brand"),
        name: text(name, "name"),
        number: text(number, "number"),
      };
      return { parts, key: choiceKey(parts.brand, parts.name, parts.number) };
    },
    isValue: (value) =>
      Array.isArray(value) &&
      value.length <= 50 &&
      value.every((id) => typeof id === "string" && PRODUCT_ID_RE.test(id)),
  },
};

/**
 * Checks choices sent by the client. A null value means "forget this".
 * @returns {Array<{kind: string, key: string, parts: object, value: unknown}>}
 * @throws {Error} with a message fit for the admin
 */
function readChoices(input) {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_CHOICES) {
    throw new Error("Send a list of choices to save.");
  }
  return input.map((choice) => {
    const kind = Object.hasOwn(KINDS, choice?.kind) ? KINDS[choice.kind] : null;
    if (!kind) throw new Error("That kind of choice is not known.");
    const { parts, key } = kind.read(choice);
    if (choice.value !== null && !kind.isValue(choice.value)) {
      throw new Error("That choice has no valid value.");
    }
    return { kind: choice.kind, key, parts, value: choice.value };
  });
}

/** Turns stored choices into the lookup matchRows uses. */
function toLookup(docs) {
  const lookup = { colors: {}, closeSizes: {}, names: {} };
  for (const { kind, key, value } of docs) lookup[KINDS[kind].group][key] = value;
  return lookup;
}

module.exports = { readChoices, toLookup };
