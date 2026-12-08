import type { KatorErrorCode, RationalTime } from '@kator/contracts';

const INTEGER_TICKS_PATTERN = /^-?\d+$/;

export type RationalRoundingMode = 'exact' | 'floor' | 'ceil' | 'round';

export class CoreValidationError extends Error {
  readonly code: KatorErrorCode;

  constructor(code: KatorErrorCode, message: string) {
    super(message);
    this.name = 'CoreValidationError';
    this.code = code;
  }
}

function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

function lcmBigInt(a: bigint, b: bigint): bigint {
  return (a / gcdBigInt(a, b)) * b;
}

function toSafePositiveNumber(value: bigint, label: string): number {
  if (value <= 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CoreValidationError(
      'INVALID_TIME_BASE',
      `${label} exceeds safe positive integer range: ${value.toString()}`,
    );
  }
  return Number(value);
}

/** Validates and constructs a rational time value without floating-point rounding. */
export function createRationalTime(
  ticks: string | number | bigint,
  rateNumerator: number,
  rateDenominator = 1,
): RationalTime {
  if (!Number.isSafeInteger(rateNumerator) || rateNumerator <= 0) {
    throw new CoreValidationError(
      'INVALID_TIME_BASE',
      `rateNumerator must be a positive safe integer, received ${String(rateNumerator)}`,
    );
  }
  if (!Number.isSafeInteger(rateDenominator) || rateDenominator <= 0) {
    throw new CoreValidationError(
      'INVALID_TIME_BASE',
      `rateDenominator must be a positive safe integer, received ${String(rateDenominator)}`,
    );
  }

  let normalizedTicks: string;
  if (typeof ticks === 'bigint') {
    normalizedTicks = ticks.toString();
  } else if (typeof ticks === 'number') {
    if (!Number.isSafeInteger(ticks)) {
      throw new CoreValidationError(
        'INVALID_TIME_BASE',
        `numeric ticks must be a safe integer, received ${String(ticks)}`,
      );
    }
    normalizedTicks = String(Object.is(ticks, -0) ? 0 : ticks);
  } else {
    if (!INTEGER_TICKS_PATTERN.test(ticks)) {
      throw new CoreValidationError(
        'INVALID_TIME_BASE',
        `ticks must be an integer string, received "${ticks}"`,
      );
    }
    normalizedTicks = BigInt(ticks).toString();
  }

  return {
    ticks: normalizedTicks,
    rateNumerator,
    rateDenominator,
  };
}

function assertValidRationalTime(time: RationalTime): bigint {
  const validated = createRationalTime(time.ticks, time.rateNumerator, time.rateDenominator);
  return BigInt(validated.ticks);
}

/** Compares two rational times exactly using BigInt cross-multiplication. */
export function compareRationalTime(a: RationalTime, b: RationalTime): -1 | 0 | 1 {
  const aTicks = assertValidRationalTime(a);
  const bTicks = assertValidRationalTime(b);

  const left = aTicks * BigInt(a.rateDenominator) * BigInt(b.rateNumerator);
  const right = bTicks * BigInt(b.rateDenominator) * BigInt(a.rateNumerator);

  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/** Adds or subtracts two rational times cleanly in exact BigInt rational arithmetic. */
function combineRationalTime(a: RationalTime, b: RationalTime, sign: 1n | -1n): RationalTime {
  const aTicks = assertValidRationalTime(a);
  const bTicks = assertValidRationalTime(b);

  if (a.rateNumerator === b.rateNumerator && a.rateDenominator === b.rateDenominator) {
    return createRationalTime(aTicks + sign * bTicks, a.rateNumerator, a.rateDenominator);
  }

  // Reduce each fraction ticks * rateDenominator / rateNumerator to minimal denominator.
  const aGcd = gcdBigInt(BigInt(a.rateDenominator), BigInt(a.rateNumerator));
  const bGcd = gcdBigInt(BigInt(b.rateDenominator), BigInt(b.rateNumerator));

  const aDen = BigInt(a.rateNumerator) / aGcd;
  const aNumFactor = BigInt(a.rateDenominator) / aGcd;
  const bDen = BigInt(b.rateNumerator) / bGcd;
  const bNumFactor = BigInt(b.rateDenominator) / bGcd;

  const commonDen = lcmBigInt(aDen, bDen);
  const combinedNum =
    aTicks * aNumFactor * (commonDen / aDen) + sign * bTicks * bNumFactor * (commonDen / bDen);

  const finalGcd = gcdBigInt(combinedNum, commonDen);
  const reducedTicks = combinedNum / finalGcd;
  const reducedRateNumerator = commonDen / finalGcd;

  return createRationalTime(
    reducedTicks,
    toSafePositiveNumber(reducedRateNumerator, 'combined rateNumerator'),
    1,
  );
}

export function addRationalTime(a: RationalTime, b: RationalTime): RationalTime {
  return combineRationalTime(a, b, 1n);
}

export function subtractRationalTime(a: RationalTime, b: RationalTime): RationalTime {
  return combineRationalTime(a, b, -1n);
}

/**
 * Converts a rational time onto a target time base using BigInt arithmetic.
 * Defaults to 'exact' and throws INVALID_TIME_BASE when precision would be lost.
 */
export function convertRationalTime(
  time: RationalTime,
  targetRateNumerator: number,
  targetRateDenominator = 1,
  rounding: RationalRoundingMode = 'exact',
): RationalTime {
  const ticks = assertValidRationalTime(time);
  const targetBase = createRationalTime(0, targetRateNumerator, targetRateDenominator);

  const numerator = ticks * BigInt(time.rateDenominator) * BigInt(targetBase.rateNumerator);
  const denominator = BigInt(time.rateNumerator) * BigInt(targetBase.rateDenominator);

  const quotient = numerator / denominator;
  const remainder = numerator % denominator;

  if (remainder === 0n) {
    return createRationalTime(quotient, targetBase.rateNumerator, targetBase.rateDenominator);
  }

  if (rounding === 'exact') {
    throw new CoreValidationError(
      'INVALID_TIME_BASE',
      `Cannot convert ${time.ticks}*${String(time.rateDenominator)}/${String(time.rateNumerator)} cleanly to ${String(targetBase.rateNumerator)}/${String(targetBase.rateDenominator)} without rounding`,
    );
  }

  let adjusted = quotient;
  if (rounding === 'floor') {
    if (remainder < 0n) adjusted -= 1n;
  } else if (rounding === 'ceil') {
    if (remainder > 0n) adjusted += 1n;
  } else {
    const absRem = remainder < 0n ? -remainder : remainder;
    if (absRem * 2n >= denominator) {
      adjusted += numerator >= 0n ? 1n : -1n;
    }
  }

  return createRationalTime(adjusted, targetBase.rateNumerator, targetBase.rateDenominator);
}

/** Converts a rational time to seconds for display or adapter boundary quantization. */
export function rationalTimeToSeconds(time: RationalTime): number {
  const ticks = assertValidRationalTime(time);
  const result = (Number(ticks) * time.rateDenominator) / time.rateNumerator;
  if (!Number.isFinite(result)) {
    throw new CoreValidationError(
      'INVALID_TIME_BASE',
      'Rational time overflows finite IEEE-754 seconds representation',
    );
  }
  return result;
}

function roundFloatWithMode(value: number, mode: Exclude<RationalRoundingMode, 'exact'>): number {
  if (mode === 'floor') {
    return Math.floor(value);
  }
  if (mode === 'ceil') {
    return Math.ceil(value);
  }
  // Half-away-from-zero to match BigInt convertRationalTime(..., 'round') for negative ties.
  return value < 0 ? -Math.round(-value) : Math.round(value);
}

/** Quantizes a finite second value onto a rational time base using unified rounding semantics. */
export function secondsToRationalTime(
  seconds: number,
  rateNumerator: number,
  rateDenominator = 1,
  rounding: Exclude<RationalRoundingMode, 'exact'> = 'round',
): RationalTime {
  if (!Number.isFinite(seconds)) {
    throw new CoreValidationError(
      'INVALID_TIME_BASE',
      `seconds must be finite, received ${String(seconds)}`,
    );
  }
  const base = createRationalTime(0, rateNumerator, rateDenominator);
  const scaled = (seconds * base.rateNumerator) / base.rateDenominator;
  const ticks = roundFloatWithMode(scaled, rounding);
  if (!Number.isSafeInteger(ticks)) {
    throw new CoreValidationError(
      'INVALID_TIME_BASE',
      `Quantized ticks exceed safe integer range for seconds=${String(seconds)}`,
    );
  }
  return createRationalTime(ticks, base.rateNumerator, base.rateDenominator);
}

/** Formats rational seconds deterministically for OpenFilm media fragments without trailing float noise. */
export function formatMediaFragmentSeconds(time: RationalTime, maxDecimals = 6): string {
  const seconds = rationalTimeToSeconds(time);
  if (seconds < 0) {
    throw new CoreValidationError(
      'SOURCE_RANGE_OUT_OF_BOUNDS',
      'Media fragment time cannot be negative',
    );
  }
  if (!Number.isInteger(maxDecimals) || maxDecimals < 0 || maxDecimals > 9) {
    throw new CoreValidationError(
      'INVALID_TIME_BASE',
      `maxDecimals must be an integer in [0, 9], received ${String(maxDecimals)}`,
    );
  }
  const fixed = seconds.toFixed(maxDecimals);
  return fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed;
}

/** Enforces half-open [start, end) interval semantics with exact rational comparison. */
export function assertHalfOpenInterval(start: RationalTime, end: RationalTime): void {
  if (compareRationalTime(start, end) >= 0) {
    throw new CoreValidationError(
      'SOURCE_RANGE_OUT_OF_BOUNDS',
      'Half-open interval [start, end) requires start < end',
    );
  }
}

/** Returns true when two valid half-open intervals [aStart, aEnd) and [bStart, bEnd) intersect. */
export function intervalsOverlap(
  aStart: RationalTime,
  aEnd: RationalTime,
  bStart: RationalTime,
  bEnd: RationalTime,
): boolean {
  assertHalfOpenInterval(aStart, aEnd);
  assertHalfOpenInterval(bStart, bEnd);
  return compareRationalTime(aStart, bEnd) < 0 && compareRationalTime(bStart, aEnd) < 0;
}

/** Returns true when two valid half-open intervals meet end-to-start with zero gap and zero overlap. */
export function intervalsAdjacent(
  aStart: RationalTime,
  aEnd: RationalTime,
  bStart: RationalTime,
  bEnd: RationalTime,
): boolean {
  assertHalfOpenInterval(aStart, aEnd);
  assertHalfOpenInterval(bStart, bEnd);
  return compareRationalTime(aEnd, bStart) === 0 || compareRationalTime(bEnd, aStart) === 0;
}

/** Verifies that a clip source interval [sourceIn, sourceOut) lies within [0, sourceDuration). */
export function assertWithinSourceBounds(
  sourceIn: RationalTime,
  sourceOut: RationalTime,
  sourceDuration: RationalTime,
): void {
  const zero = createRationalTime(0, sourceDuration.rateNumerator, sourceDuration.rateDenominator);
  if (compareRationalTime(sourceIn, zero) < 0) {
    throw new CoreValidationError('SOURCE_RANGE_OUT_OF_BOUNDS', 'sourceIn cannot be negative');
  }
  assertHalfOpenInterval(sourceIn, sourceOut);
  if (compareRationalTime(sourceOut, sourceDuration) > 0) {
    throw new CoreValidationError('SOURCE_RANGE_OUT_OF_BOUNDS', 'sourceOut exceeds sourceDuration');
  }
}
