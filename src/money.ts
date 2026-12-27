// Deterministic money helpers. Mirror the rounding rules in Zachary Vorsteg's iOS apps
// (Palm Beach CRE Underwrite, Jet & Hangar Spec + Tax Calc, Florida Marine & Slip Calc).

export const MAX_AMOUNT = 1_000_000_000_000;

/** Snap binary floating point noise (e.g. 23400.000000000004) before rounding decisions. */
function snap(x: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}

/** Half-up rounding to cents (Swift NSDecimalRound .plain / Double.rounded()). */
export function roundCents(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const scaled = snap(Math.abs(value) * 100, 6);
  const r = Math.round(scaled) / 100;
  return value < 0 ? -r : r;
}

/**
 * Number of $100 units "or fraction thereof" (F.S. § 201.02 / § 201.08).
 * Works in whole cents so binary noise never adds a unit. Mirrors Money.hundredDollarUnits.
 */
export function hundredDollarUnits(amount: number): number {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return Math.ceil(snap(Math.round(amount * 100) / 10_000, 6));
}

/** Clamp to finite, non-negative, below one trillion (mirrors Money.sanitized). */
export function sanitize(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(value, MAX_AMOUNT);
}

/** Round a ratio/percentage for compact output. */
export function roundTo(value: number, decimals: number): number {
  const f = 10 ** decimals;
  const r = Math.round(snap(Math.abs(value) * f, 6)) / f;
  return value < 0 ? -r : r;
}

/** Normalize a feet measurement to 1/100 ft so binary noise never flips a boundary comparison. */
export function feetUnits(value: number): number {
  return Math.round(snap(value * 100, 6));
}
