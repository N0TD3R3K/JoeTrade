import { sha256 } from "../http";
import type { Env, Customer } from "../env";
import { sanctionCatalog } from "../../../shared/governance/registry";
import { all, one, add, fail, str, integer, operator, type Context, type Input, type Row } from "./core";
export const permissions = ["rules.edit", "rules.approve", "rules.publish", "company.payroll.approve", "company.contract.approve", "fiscal.approve", "fiscal.pay", "clearing.classify", "clearing.approve", "case.read", "case.investigate", "case.decide", "case.appeal", "case.hold", "fine.collect", "fine.refund"] as const;
export async function v2Installed(e: Env) { return Boolean(await one(e, "SELECT 1 FROM sqlite_master WHERE type='table' AND name='rule_versions'")); }
export async function permission(e: Env, actor: Customer, name: string, now: number) {
  operator(actor);
  await (await import("./enforcement")).assertNotRestricted({ e, now }, "member", actor.id, "administrative");
  if (!await v2Installed(e)) fail("Apply the V2 workflow migration before enabling new governance operations.", "V2_MIGRATION_REQUIRED", 503);
  if (!await one(e, "SELECT 1 FROM governance_grants WHERE actor_id=? AND permission=? AND revoked_at IS NULL AND granted_at<=?", actor.id, name, now))
    fail(`A separate ${name} permission is required.`, "SCOPED_PERMISSION_REQUIRED", 403);
}
export async function effectiveRules(e: Env, now: number) {
  if (!await v2Installed(e)) return [];
  const rows = await all(e, "SELECT * FROM rule_versions WHERE state='published' AND approved_at IS NOT NULL AND published_at<=? AND effective_at<=? ORDER BY layer,version DESC", now, now);
  return rows.filter((r,i) => rows.findIndex((other) => other.layer === r.layer) === i);
}
export async function effectiveRule(e: Env, layer: string, now: number) {
  return (await effectiveRules(e, now)).find((r) => r.layer === layer) ?? null;
}
export async function feature(c: Context, name: string): Promise<Row & { config: Row }> {
  const rule = await effectiveRule(c.e, "JUEP", c.now);
  if (!rule || JSON.parse(rule.config_json).features?.[name] !== true)
    fail(`This operation needs an effective approved ${name} policy.`, "EFFECTIVE_POLICY_REQUIRED");
  return { ...rule, config: JSON.parse(rule.config_json) };
}
export async function independent(c: Context, companyId?: string | null, excluded: string[] = []) {
  if (excluded.includes(c.actor.id) || (companyId && (
    await one(c.e, "SELECT 1 FROM economy_company_roles WHERE company_id=? AND customer_id=?", companyId, c.actor.id) ||
    await one(c.e, "SELECT 1 FROM governance_conflicts WHERE actor_id=? AND company_id=?", c.actor.id, companyId))))
    fail("An independent reviewer is required; disclose this interest and recuse.", "REVIEWER_CONFLICT", 403);
}
export async function governingLaw(c: Context): Promise<Row & { config: Row }> {
  const law = await effectiveRule(c.e, "JUTL", c.now);
  if (!law) fail("JUTL must be formally approved, published and effective before enforcement.", "EFFECTIVE_LAW_REQUIRED");
  const config = JSON.parse(law.config_json);
  if (config.catalog !== "jutl-v2" || config.responseSeconds !== 259200 || config.appealSeconds !== 604800 ||
      config.initialHoldSeconds !== 129600 || config.maximumHoldSeconds !== 604800 || !config.retentionPolicy)
    fail("The published law must specify the supported procedures, review roles and retention policy.", "LEGAL_PROCEDURE_REQUIRED");
  return { ...law, config };
}
export async function governanceAction(c: Context, action: string, b: Input): Promise<unknown> {
  if (action === "authority.grant" || action === "authority.revoke") {
    if (c.actor.role !== "administrator" || c.actor.status !== "active")
      fail("A Banking administrator must explicitly authorize new governance access.", "ADMINISTRATOR_REQUIRED", 403);
    const actor = str(b.actorId), name = str(b.permission), evidence = str(b.evidence, "approval evidence", 2000);
    if (!(permissions as readonly string[]).includes(name) || !await one(c.e, "SELECT 1 FROM bank_customers WHERE id=? AND role IN ('operator','administrator') AND status='active'", actor))
      fail("Select an active staff identity and supported permission.");
    if (action === "authority.grant") add(c, "INSERT INTO governance_grants(actor_id,permission,granted_by,granted_at,evidence) VALUES(?,?,?,?,?) ON CONFLICT(actor_id,permission) DO UPDATE SET granted_by=excluded.granted_by,granted_at=excluded.granted_at,evidence=excluded.evidence,revoked_at=NULL", actor, name, c.actor.id, c.now, evidence);
    else add(c, "UPDATE governance_grants SET revoked_at=? WHERE actor_id=? AND permission=?", c.now, actor, name);
    return { state: action.endsWith("grant") ? "granted" : "revoked" };
  }
  if (action === "conflict.declare") {
    operator(c.actor);
    add(c, "INSERT INTO governance_conflicts(id,actor_id,company_id,case_id,disclosure,created_at) VALUES(?,?,?,?,?,?)", c.id, c.actor.id,
      typeof b.companyId === "string" && b.companyId ? b.companyId : null, typeof b.caseId === "string" && b.caseId ? b.caseId : null,
      str(b.disclosure, "interest disclosure", 3000), c.now);
    return { id: c.id, state: "disclosed" };
  }
  if (action === "rule.draft") {
    await permission(c.e, c.actor, "rules.edit", c.now);
    const layer = str(b.layer), title = str(b.title, "rule title", 180), content = str(b.content, "complete rule text", 100000);
    if (!["JUTL", "JUEP", "Operational Regulations"].includes(layer)) fail("Choose a supported rule layer.");
    if (!b.config || typeof b.config !== "object" || Array.isArray(b.config)) fail("Provide reviewed policy parameters.");
    const config = b.config as Row;
    if (config.features && (typeof config.features !== "object" || Object.values(config.features).some((v) => typeof v !== "boolean"))) fail("Feature approvals must be explicit booleans.");
    const v = (await one(c.e, "SELECT COALESCE(MAX(version),0)+1 AS v FROM rule_versions WHERE layer=?", layer))!.v;
    const hash = await sha256(JSON.stringify({ layer, title, content, config }));
    add(c, "INSERT INTO rule_versions(id,layer,version,title,content,terms_hash,config_json,created_by,created_at,supersedes_id) VALUES(?,?,?,?,?,?,?,?,?,?)",
      c.id, layer, v, title, content, hash, JSON.stringify(config), c.actor.id, c.now, typeof b.supersedesId === "string" && b.supersedesId ? b.supersedesId : null);
    return { id: c.id, version: v, termsHash: hash, state: "draft" };
  }
  if (["rule.approve", "rule.publish", "rule.retire"].includes(action)) {
    await permission(c.e, c.actor, action === "rule.approve" ? "rules.approve" : "rules.publish", c.now);
    const rule = await one(c.e, "SELECT * FROM rule_versions WHERE id=?", str(b.id));
    if (!rule || rule.terms_hash !== b.termsHash || b.confirm !== true) fail("Read and confirm the exact rule version and content hash.");
    if (action === "rule.approve") {
      if (rule.state !== "draft") fail("Only a draft can be approved.");
      if (rule.created_by === c.actor.id) fail("A different authorized reviewer must approve the draft.", "REVIEWER_CONFLICT", 403);
      add(c, "UPDATE rule_versions SET state='approved',approved_by=?,approved_at=? WHERE id=?", c.actor.id, c.now, rule.id);
    } else if (action === "rule.publish") {
      if (rule.state !== "approved") fail("Approve the exact version before publication.");
      const config = JSON.parse(rule.config_json);
      if (rule.layer === "JUTL") {
        if (config.catalog !== "jutl-v2" || config.responseSeconds !== 259200 || config.appealSeconds !== 604800 || config.initialHoldSeconds !== 129600 || config.maximumHoldSeconds !== 604800 || !config.retentionPolicy)
          fail("Formal publication needs the supported V2 procedures and an approved retention/access policy.");
        if (rule.content.includes("Status: NOT EFFECTIVE") || rule.content.includes("(Draft for Approval)")) fail("Publish a final approved text rather than one still labeled not effective or draft for approval.");
        for (const article of sanctionCatalog) {
          const marker = `Article ${article.article} —`, start = rule.content.indexOf(marker), end = rule.content.indexOf("\nArticle ", start + marker.length), section = rule.content.slice(start, end < 0 ? undefined : end);
          if (start < 0 || article.levels.some((l) => !section.includes(`Severity ${l.severity}: ${l.description}`))) fail(`Article ${article.article} must match the supported V2 sanction catalog.`);
        }
      }
      if (rule.layer === "JUEP") {
        const f = config.features ?? {};
        if (f.capitalPayroll) integer(config.capitalPayrollMaximumCents, "approved payroll cap", 1);
        if (f.acquisitions && (config.acquisitionConsent !== "all_owners" || !Number.isSafeInteger(config.acquisitionQuoteMaximumSeconds) || config.acquisitionQuoteMaximumSeconds < 1 || config.acquisitionQuoteMaximumSeconds > 86400)) fail("The supported acquisition policy needs unanimous consent and a reviewed quote limit up to one day.");
        if (f.ubi && (config.ubiTaxClassification !== "exempt" || !Number.isSafeInteger(config.ubiWeeklyCents) || config.ubiWeeklyCents <= 0 || !Number.isSafeInteger(config.ubiCommitmentWeeks) || config.ubiCommitmentWeeks < 1 || config.ubiCommitmentWeeks > 52 || !config.ubiEligibilityCriteria || !f.fiscal)) fail("The supported UBI policy needs explicit exempt treatment, a weekly amount and 1–52 funded weeks.");
        if (f.issuance) fail("Issuance cannot be activated until its thresholds, approvals and exit conditions are formally specified and supported.");
      }
      const at = integer(b.effectiveAt, "effective time", c.now), location = str(b.publicLocation, "public rules location", 500);
      const u = new URL(location);
      if (u.protocol !== "https:" && !(c.e.ENVIRONMENT === "local" && ["localhost", "127.0.0.1"].includes(u.hostname))) fail("Use a public secure rules URL.");
      add(c, "UPDATE rule_versions SET state='published',published_by=?,published_at=?,effective_at=?,public_location=? WHERE id=?", c.actor.id, c.now, at, location, rule.id);
      if (rule.supersedes_id && at <= c.now) add(c, "UPDATE rule_versions SET state='retired' WHERE id=? AND state='published' AND effective_at<=?", rule.supersedes_id, c.now);
    } else {
      if (rule.state !== "published") fail("Only a published version can be retired.");
      add(c, "UPDATE rule_versions SET state='retired' WHERE id=?", rule.id);
    }
    return { id: rule.id, state: action.slice(5) + (action === "rule.publish" ? "ed" : "d") };
  }
  return undefined;
}
export async function formationPolicy(e: Env, now: number) {
  const r = await effectiveRule(e, "JUEP", now);
  const config = r ? JSON.parse(r.config_json) : {};
  return config.features?.formation === true ? {
    enabled: true, ruleId: r!.id, termsHash: r!.terms_hash, contributionCents: 500000, lockedCents: 100000, operatingCents: 400000,
  } : { enabled: false, ruleId: null, termsHash: null };
}
export async function acquisitionPolicy(e: Env, now: number) {
  const r = await effectiveRule(e, "JUEP", now), config = r ? JSON.parse(r.config_json) : {};
  return { enabled: config.features?.acquisitions === true && config.acquisitionConsent === "all_owners" && Number.isSafeInteger(config.acquisitionQuoteMaximumSeconds),
    ruleId: r?.id ?? null, consent: config.acquisitionConsent ?? null,
    quoteMaximumSeconds: config.acquisitionQuoteMaximumSeconds ?? null, liabilityAdjusted: config.acquisitionLiabilityAdjusted === true };
}
export async function publicGovernance(e: Env, now: number) {
  if (!await v2Installed(e)) return { rules: [], effective: [], enforcement: [], migrationRequired: true };
  const rules = await all(e, "SELECT id,layer,version,title,content,terms_hash,state,approved_by,approved_at,published_by,published_at,effective_at,public_location,supersedes_id,config_json FROM rule_versions WHERE state IN ('published','retired') ORDER BY layer,version DESC");
  return { rules, effective: (await effectiveRules(e, now)).map((r) => ({ id: r.id, layer: r.layer, version: r.version })),
    enforcement: await all(e, "SELECT article,COUNT(*) AS decisions FROM financial_cases c WHERE c.state='closed' GROUP BY article") };
}
