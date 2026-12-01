/** Selected 1.0.1-beta rules. These are contracts, not policy activation. */
export const RELEASE_VERSION = "1.0.1-beta" as const;
export const V101_POLICY = Object.freeze({
  version: RELEASE_VERSION,
  reserveCapitalCents: 50_000_000,
  reserveFloorCents: 45_000_000,
  totalLoanBudgetCents: 5_000_000,
  memberLoanBudgetCents: 2_000_000,
  companyLoanBudgetCents: 3_000_000,
  memberLoanMinimumCents: 10_000,
  memberLoanMaximumCents: 100_000,
  companyLoanMinimumCents: 100_000,
  companyLoanMaximumCents: 3_000_000,
  loanTermsWeeks: Object.freeze([2, 4] as const),
  offerLifetimeSeconds: 172_800,
  loanGraceSeconds: 86_400,
  lateFeeBasisPoints: 100,
  lateFeeMaximumCents: 1_000,
  publicCashMinimumCents: 500_000,
  publicCapitalLockCents: 100_000,
  publicOfferMinimumCents: 250_000,
  initialSharePriceMinimumCents: 500,
  floatingRateCeilingPpm: 20_000,
  fixedDeposits: Object.freeze([
    Object.freeze({ termWeeks: 2, weeklyRatePpm: 10_000 }),
    Object.freeze({ termWeeks: 4, weeklyRatePpm: 15_000 }),
    Object.freeze({ termWeeks: 8, weeklyRatePpm: 22_500 }),
  ] as const),
  fixedBillingOnly: true,
  tradingTimeZone: "America/New_York",
  tickSeconds: 60,
} as const);

/** Advertise availability honestly while the legacy engines remain in use. */
export const V101_CAPABILITIES = Object.freeze({
  targetVersion: RELEASE_VERSION,
  stage: "stage1-foundations",
  contacts: true,
  explicitLimitPrice: true,
  stockMatching: "legacy-immediate",
  singleExecutionPrice: false,
  minuteMatching: false,
  tradeCandles: false,
  privateToPublic: false,
  companyLoans: false,
  fundedDeposits: false,
  reserveCapitalCommand: false,
  externalCompanySpending: false,
  variableBilling: false,
} as const);

export type Borrower = { kind: "member"; customerId: string } | { kind: "company"; companyId: string };
export type PriceSeries = "trade" | "indicative" | "legacy_quote";
export type CreditState = "active" | "in_grace" | "overdue" | "restructured" | "repaid" | "written_off";
export interface CreditTermsV101 {
  version: typeof RELEASE_VERSION;
  borrower: Borrower;
  principalCents: number;
  termWeeks: 2 | 4;
  weeklyRatePpm: number;
  offerExpiresAt: number;
  graceSeconds: 86400;
  termsHash: string;
}
export interface CandleV101 {
  assetId: string;
  series: PriceSeries;
  startAt: number;
  endAt: number;
  openCents: number | null;
  highCents: number | null;
  lowCents: number | null;
  closeCents: number | null;
  volumeUnits: number;
  tradeCount: number;
  carried: boolean;
  complete: boolean;
  revision: number;
}
export interface FixedBillingTermsV101 {
  companyId: string;
  productVersionId: string;
  amountCents: number;
  currency: "J$";
  intervalDays: number;
  termsHash: string;
}

const MAX_CENTS = 1_000_000_000_000;
export function whole(value: number, name: string, minimum = 0, maximum = MAX_CENTS): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum)
    throw new RangeError(`Invalid ${name}.`);
  return value;
}
function safe(value: bigint): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("Amount exceeds safe precision.");
  return Number(value);
}
const ceilDiv = (n: bigint, d: bigint) => (n + d - 1n) / d;
export const WEEK_SECONDS = 604_800;
const INTEREST_DENOMINATOR = 1_000_000n * BigInt(WEEK_SECONDS);

export function planCapitalIncrease(capitalAlreadyIssuedCents: number, actualReserveCents: number) {
  whole(capitalAlreadyIssuedCents, "issued capital"); whole(actualReserveCents, "reserve");
  if (capitalAlreadyIssuedCents > V101_POLICY.reserveCapitalCents)
    throw new RangeError("Reconcile the approved capital basis before changing it.");
  const increaseCents = V101_POLICY.reserveCapitalCents - capitalAlreadyIssuedCents;
  return { increaseCents, resultingReserveCents: safe(BigInt(actualReserveCents) + BigInt(increaseCents)),
    capitalTargetCents: V101_POLICY.reserveCapitalCents, monetarySupplyChangeCents: increaseCents };
}

export function creditCapacity(input: {
  reserveCents: number; interestCommittedCents: number; otherCommittedCents: number;
  memberOutstandingCents: number; companyOutstandingCents: number;
  memberOffersCents: number; companyOffersCents: number;
}) {
  for (const name of ["reserveCents","interestCommittedCents","otherCommittedCents","memberOutstandingCents","companyOutstandingCents","memberOffersCents","companyOffersCents"] as const) whole(input[name], name);
  const offers = input.memberOffersCents + input.companyOffersCents;
  const cash = Math.max(0, input.reserveCents - V101_POLICY.reserveFloorCents - input.interestCommittedCents - input.otherCommittedCents - offers);
  const total = Math.max(0, V101_POLICY.totalLoanBudgetCents - input.memberOutstandingCents - input.companyOutstandingCents - offers);
  return {
    globalCents: Math.min(cash, total),
    memberCents: Math.min(cash, total, Math.max(0, V101_POLICY.memberLoanBudgetCents - input.memberOutstandingCents - input.memberOffersCents)),
    companyCents: Math.min(cash, total, Math.max(0, V101_POLICY.companyLoanBudgetCents - input.companyOutstandingCents - input.companyOffersCents)),
  };
}

export function validateCreditRequest(kind: Borrower["kind"], principalCents: number, termWeeks: number) {
  if (kind !== "member" && kind !== "company") throw new RangeError("Unknown borrower kind.");
  whole(principalCents, "loan principal", kind === "member" ? V101_POLICY.memberLoanMinimumCents : V101_POLICY.companyLoanMinimumCents,
    kind === "member" ? V101_POLICY.memberLoanMaximumCents : V101_POLICY.companyLoanMaximumCents);
  if (termWeeks !== 2 && termWeeks !== 4) throw new RangeError("Choose a two- or four-week loan.");
  return { kind, principalCents, termWeeks: termWeeks as 2 | 4 };
}

export function principalInstallments(principalCents: number, weeks: 2 | 4) {
  whole(principalCents, "principal", 1);
  if (weeks !== 2 && weeks !== 4) throw new RangeError("Invalid installment term.");
  const base = Math.floor(principalCents / weeks), remainder = principalCents % weeks;
  return Array.from({ length: weeks }, (_, i) => base + (i < remainder ? 1 : 0));
}

/** Remainder units carry across checkpoints; never round each short interval. */
export function accrueSimpleInterest(principalCents: number, ratePpm: number, elapsedSeconds: number, remainderUnits = 0) {
  whole(principalCents, "principal"); whole(ratePpm, "weekly rate", 0, 1_000_000);
  whole(elapsedSeconds, "elapsed seconds", 0, 100 * 366 * 86400);
  whole(remainderUnits, "interest remainder", 0, Number(INTEREST_DENOMINATOR) - 1);
  const numerator = BigInt(principalCents) * BigInt(ratePpm) * BigInt(elapsedSeconds) + BigInt(remainderUnits);
  return { interestCents: safe(numerator / INTEREST_DENOMINATOR), remainderUnits: Number(numerator % INTEREST_DENOMINATOR) };
}

export function quoteFixedDeposit(principalCents: number, termWeeks: number) {
  whole(principalCents, "deposit principal", 1);
  const product = V101_POLICY.fixedDeposits.find(p => p.termWeeks === termWeeks);
  if (!product) throw new RangeError("Choose a two-, four- or eight-week deposit.");
  const accrued = accrueSimpleInterest(principalCents, product.weeklyRatePpm, product.termWeeks * WEEK_SECONDS);
  const maximumInterestCents = safe(ceilDiv(BigInt(principalCents) * BigInt(product.weeklyRatePpm) * BigInt(product.termWeeks), 1_000_000n));
  return { ...product, principalCents, interestCents: accrued.interestCents, maximumInterestCents,
    maturitySeconds: product.termWeeks * WEEK_SECONDS, payoutCents: safe(BigInt(principalCents) + BigInt(accrued.interestCents)) };
}

export function demandInterestCommitment(principalCents: number, remainingSeconds: number) {
  whole(principalCents, "savings principal"); whole(remainingSeconds, "funded interval", 0, WEEK_SECONDS);
  return safe(ceilDiv(BigInt(principalCents) * BigInt(V101_POLICY.floatingRateCeilingPpm) * BigInt(remainingSeconds), INTEREST_DENOMINATOR));
}

export function quoteEarlyFixedDeposit(principalCents:number, termWeeks:number, elapsedSeconds:number, demandSegments:readonly {ratePpm:number;seconds:number}[]) {
  const product=quoteFixedDeposit(principalCents,termWeeks);
  whole(elapsedSeconds,"elapsed deposit time",0,product.maturitySeconds);
  let covered=0,variableNumerator=0n;
  for(const segment of demandSegments){
    whole(segment.ratePpm,"demand rate",0,V101_POLICY.floatingRateCeilingPpm);whole(segment.seconds,"rate interval",0,product.maturitySeconds);
    covered+=segment.seconds;variableNumerator+=BigInt(principalCents)*BigInt(segment.ratePpm)*BigInt(segment.seconds);
  }
  if(covered!==elapsedSeconds)throw new RangeError("Rate history must cover the exact elapsed interval.");
  const fixedNumerator=BigInt(principalCents)*BigInt(product.weeklyRatePpm)*BigInt(elapsedSeconds);
  const interestCents=safe((fixedNumerator<variableNumerator?fixedNumerator:variableNumerator)/INTEREST_DENOMINATOR);
  return {principalCents,interestCents,payoutCents:safe(BigInt(principalCents)+BigInt(interestCents)),feeCents:0};
}

export function lateFeeAtCutoff(dueAt: number, now: number, overdueScheduledPrincipalCents: number, alreadyAssessed: boolean) {
  whole(dueAt, "due instant"); whole(now, "current instant"); whole(overdueScheduledPrincipalCents, "overdue principal");
  const assess = !alreadyAssessed && overdueScheduledPrincipalCents > 0 && now - dueAt >= V101_POLICY.loanGraceSeconds;
  const fee = (BigInt(overdueScheduledPrincipalCents) * 100n + 5000n) / 10000n;
  return { assess, feeCents: assess ? Math.min(V101_POLICY.lateFeeMaximumCents, safe(fee)) : 0 };
}

export function quotePublicOffering(input: { cashCents: number; availableCents: number; totalShares: number; publicShares: number; initialPriceCents: number }) {
  whole(input.cashCents, "total company cash", V101_POLICY.publicCashMinimumCents);
  whole(input.availableCents, "available company cash", V101_POLICY.publicCapitalLockCents);
  if (input.availableCents > input.cashCents) throw new RangeError("Available cash exceeds posted company cash.");
  whole(input.totalShares, "total shares", 1, 1_000_000);
  whole(input.publicShares, "public shares", 1, input.totalShares);
  whole(input.initialPriceCents, "initial price", V101_POLICY.initialSharePriceMinimumCents);
  const n = BigInt(input.totalShares), q = BigInt(input.publicShares), cash = BigInt(input.cashCents);
  if (2n * q < n) throw new RangeError("Offer at least 50% of the share supply.");
  const gross = q * BigInt(input.initialPriceCents), minimum = ceilDiv(cash * q, n);
  if (gross < BigInt(V101_POLICY.publicOfferMinimumCents) || gross < minimum)
    throw new RangeError("Public offer value is below its cash-backed minimum.");
  const grossOfferCents = safe(gross), notionalValuationCents = safe(n * BigInt(input.initialPriceCents));
  whole(grossOfferCents, "offered value"); whole(notionalValuationCents, "notional valuation");
  return { ...input, lockedCents: V101_POLICY.publicCapitalLockCents,
    remainingOperatingCents: input.cashCents - V101_POLICY.publicCapitalLockCents,
    founderShares: input.totalShares - input.publicShares, publicPercent: 100 * input.publicShares / input.totalShares,
    grossOfferCents, minimumOfferCents: Math.max(V101_POLICY.publicOfferMinimumCents, safe(minimum)), notionalValuationCents };
}

export function fixedBillingReplacement(oldTerms: FixedBillingTermsV101, next: FixedBillingTermsV101) {
  for (const t of [oldTerms, next]) {
    whole(t.amountCents, "fixed price", 1); whole(t.intervalDays, "billing interval", 1, 366);
    if (t.currency !== "J$" || !t.companyId || !t.productVersionId || !t.termsHash) throw new RangeError("Invalid fixed billing terms.");
  }
  if (oldTerms.companyId !== next.companyId) throw new RangeError("Replacement must belong to the same company.");
  const changed = oldTerms.productVersionId !== next.productVersionId || oldTerms.termsHash !== next.termsHash || oldTerms.amountCents !== next.amountCents || oldTerms.intervalDays !== next.intervalDays;
  return { changed, stopOldRenewals: changed, freshConsentRequired: changed, preservePaidThrough: true as const };
}
