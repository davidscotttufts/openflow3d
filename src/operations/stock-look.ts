/** Colours of stock (0xRRGGBB): in the racks in 3D and on the stock view. */
export const STOCK_COLORS = { stock: 0x7fb0ea, item: 0x184f95, held: 0xd9600f, faded: 0xdfe3e8 } as const;

/**
 * Colours of the places of a stock scan (0xRRGGBB), by how each compares with
 * the book: on the scan view and in 3D. Places that agree are quiet; the most
 * serious differences are the strongest.
 */
export const SCAN_COLORS = {
  match: 0x9ccfa4,
  missing: 0xe0a100,
  unexpected: 0x8e6fd1,
  'wrong-item': 0xc0262d,
  'quantity-mismatch': 0xe8833a,
  'empty-but-booked': 0xd6457a,
  'occupied-but-empty': 0x2f7fc1,
  'low-confidence': 0x8a9099,
  'not-scanned': 0xeceef1,
} as const;
