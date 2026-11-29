function parseSizeRange(value) {
  if (!value || typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  // Match pattern: digits, then x/X/-, then digits
  const match = trimmed.match(/^(\d+)(?:[xX\-])(\d+)$/);
  if (!match) {
    return null;
  }

  const lo = parseInt(match[1], 10);
  const hi = parseInt(match[2], 10);

  // Normalize so lo <= hi
  return {
    lo: Math.min(lo, hi),
    hi: Math.max(lo, hi),
  };
}

function overlapScore(a, b) {
  // Handle null inputs
  if (!a || !b) {
    return 0;
  }

  // Calculate overlap: min(hi) - max(lo) + 1
  const overlapStart = Math.max(a.lo, b.lo);
  const overlapEnd = Math.min(a.hi, b.hi);

  // If ranges don't overlap, return 0
  if (overlapStart > overlapEnd) {
    return 0;
  }

  return overlapEnd - overlapStart + 1;
}

module.exports = { parseSizeRange, overlapScore };
