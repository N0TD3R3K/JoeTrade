const cents = (value: number) => {
  if (!Number.isSafeInteger(value) || value < 0 || value > 1_000_000_000_000)
    throw new RangeError("Use a nonnegative supported integer amount in cents.");
  return value;
};

/** Calculation only. An effective policy and consent are still required. */
export function standardFormationPreview(contributionCents = 500_000) {
  if (contributionCents !== 500_000)
    throw new RangeError("V2 defines only the standard J$5,000 formation. Other amounts need an approved policy.");
  return { contributionCents, lockedCents: 100_000, operatingCents: 400_000 };
}

/** K + half of posted C, rounded once to cents. No liability adjustment or fees. */
export function acquisitionPreview(lockedCents: number, operatingCents: number) {
  const value = BigInt(cents(lockedCents)) + (BigInt(cents(operatingCents)) + 1n) / 2n;
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("Unsupported acquisition value.");
  return Number(value);
}
