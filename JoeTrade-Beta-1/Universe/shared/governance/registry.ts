import sanctions from "./sanctions-v2.json";
export type RuleLayer = "JUTL" | "JUEP" | "Operational Regulations";
export interface RuleVersion {
  id: string;
  layer: RuleLayer;
  version: string;
  status: "draft" | "approved" | "published" | "retired";
  approvedBy: string | null;
  approvedAt: number | null;
  publishedAt: number | null;
  effectiveAt: number | null;
  publicLocation: string | null;
  termsHash: string | null;
  supersedes: string | null;
  scope: string;
}
const draft = (id: string, layer: RuleLayer, scope: string): RuleVersion => ({
  id, layer, version: "2.0", status: "draft", approvedBy: null, approvedAt: null,
  publishedAt: null, effectiveAt: null, publicLocation: null, termsHash: null,
  supersedes: null, scope,
});
export const draftRules: RuleVersion[] = [
  draft("jutl-v2-draft", "JUTL", "26 offenses, sanctions, investigations, appeals and privacy"),
  draft("juep-v2-design", "JUEP", "Capital, acquisition valuation, payroll and funded fiscal policy; complete review draft"),
  draft("operations-v2-design", "Operational Regulations", "Contracts, approvals, receipts, commitments and recovery; complete review draft"),
];
/** Publication of a draft is not formal publication of an effective rule. */
export function isRuleEffective(rule: RuleVersion, now: number): boolean {
  return rule.status === "published" && Boolean(rule.approvedBy?.trim()) &&
    Boolean(rule.publicLocation?.trim()) && Boolean(rule.termsHash?.trim()) &&
    [now, rule.approvedAt, rule.publishedAt, rule.effectiveAt].every((v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0) &&
    rule.approvedAt! <= rule.publishedAt! && rule.publishedAt! <= rule.effectiveAt! && rule.effectiveAt! <= now;
}
export const sanctionCatalog = sanctions;
export const governanceReadiness = {
  version: "blueprint-v2-stage-2",
  preparedDate: "2026-11-28",
  rules: draftRules,
  offenseCount: sanctions.length,
  enforcementAvailable: false,
  v2FormationAvailable: false,
  acquisitionsAvailable: false,
  capitalPayrollAvailable: false,
  b2bAvailable: false,
  ubiAvailable: false,
  conditionalIssuanceAvailable: false,
};
export function restrictionDurationLabel(seconds: number) {
  if (!Number.isSafeInteger(seconds) || seconds < 0 || seconds % 3600 !== 0 || (seconds >= 172800 && seconds % 86400 !== 0))
    throw new RangeError("Use the approved whole-hour or whole-day duration.");
  if (seconds === 0) return "No asset freezing";
  const hours = seconds / 3600;
  return hours < 48 ? `${hours} ${hours === 1 ? "hour" : "hours"}` : `${hours / 24} ${hours === 24 ? "day" : "days"}`;
}
