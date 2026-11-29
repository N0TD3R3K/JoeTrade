import { acquisitionPreview, standardFormationPreview } from "../../../shared/economy/blueprint-v2";
import { feature } from "./governance";
import { assertNotRestricted, companyFineDisclosure } from "./enforcement";
import { account, add, all, one, fail, str, integer, internalAccount, post, type Context, type Input, type Row } from "./core";

export async function companySettlement(c: Context, action: string, b: Input) {
  if (action === "formation.settle") {
    const rule = await feature(c, "formation"), companyId = str(b.companyId), name = str(b.name, "company name", 180);
    if (rule.id !== b.ruleId || rule.terms_hash !== b.termsHash || b.consent !== true) fail("A founder must consent to the exact effective V2 formation policy.", "FORMATION_CONSENT_REQUIRED");
    const amounts = standardFormationPreview(integer(b.amountCents, "standard formation contribution", 1)), owner = await account(c.e, c.actor.id);
    await assertNotRestricted(c, "member", c.actor.id, "corporate");
    if (await one(c.e, "SELECT 1 FROM economy_companies WHERE id=?", companyId)) fail("This company has already been registered.");
    if (owner.available_cents < amounts.contributionCents) fail("The founder cannot currently fund this formation.", "INSUFFICIENT_FUNDS");
    add(c, "INSERT INTO economy_companies(id,exchange_asset_id,state,display_name) VALUES(?,?,'active',?)", companyId, companyId, name);
    internalAccount(c, `company:${companyId}:operating`, "company_operating", companyId);
    internalAccount(c, "joese-capital");
    add(c, "INSERT INTO economy_company_roles(company_id,customer_id,role) VALUES(?,?,'manager')", companyId, c.actor.id);
    const ledger = post(c, "formation", "company_formation_v2", "Consented V2 formation: frozen capital and operating funds", [
      { account: owner.id, amount: -amounts.contributionCents }, { account: "joese-capital", amount: amounts.lockedCents }, { account: `company:${companyId}:operating`, amount: amounts.operatingCents },
    ], undefined, undefined, [], str(b.operationId));
    add(c, "INSERT INTO v2_formation_receipts(asset_id,owner_id,rule_id,contribution_cents,locked_cents,operating_cents,ledger_id,terms_hash) VALUES(?,?,?,?,?,?,?,?)", companyId, c.actor.id, rule.id, amounts.contributionCents, amounts.lockedCents, amounts.operatingCents, ledger, rule.terms_hash);
    add(c, "INSERT INTO company_capital_attributions(company_id,ledger_transaction_id,contribution_cents,evidence_reference) VALUES(?,?,?,?)", companyId, ledger, amounts.lockedCents, `formation:${companyId}`);
    return { id: ledger, state: "committed", ...amounts };
  }
  if (action === "acquisition.settle") {
    const rule = await feature(c, "acquisitions");
    if (rule.config.acquisitionConsent !== "all_owners" || rule.id !== b.ruleId) fail("Approve the ownership-consent policy and quote version before a whole-company sale.");
    const companyId = str(b.companyId), snapshot = b.snapshot as Row | undefined;
    if (!snapshot || !Array.isArray(b.sellers) || !b.sellers.length || b.sellers.length > 100) fail("Provide the consented company and seller snapshots.");
    const company = await one(c.e, "SELECT * FROM company_spending_balances WHERE company_id=?", companyId), capital = (await one(c.e, "SELECT COALESCE(SUM(contribution_cents),0) AS n FROM company_capital_attributions WHERE company_id=?", companyId))!.n;
    if (!company || company.posted_cents !== snapshot.operatingCents || capital !== snapshot.lockedCapitalCents || company.committed_cents !== snapshot.committedCents) fail("Company cash or obligations changed; obtain a fresh quote and consent.", "ACQUISITION_SNAPSHOT_CHANGED");
    await assertNotRestricted(c, "member", c.actor.id, "trading", companyId); await assertNotRestricted(c, "company", companyId, "corporate");
    const fines=await companyFineDisclosure(c.e,companyId,c.now),liabilities=company.committed_cents+fines.confirmed;
    if (liabilities!==snapshot.liabilitiesCents || fines.contingent!==snapshot.contingentLiabilitiesCents) fail("Disclosed confirmed or contingent obligations changed; the buyer must consent again.");
    const price = acquisitionPreview(capital, rule.config.acquisitionLiabilityAdjusted === true ? Math.max(0, company.posted_cents - liabilities) : company.posted_cents), buyer = await account(c.e, c.actor.id);
    if (price !== b.priceCents || price <= 0) fail("The quote does not match the published acquisition valuation.");
    if (buyer.available_cents < price) fail("The buyer cannot fund this acquisition.", "INSUFFICIENT_FUNDS");
    const lines = [{ account: buyer.id, amount: -price }], seen = new Set<string>(); let sum = 0;
    for (const seller of b.sellers as Row[]) {
      const id = str(seller.customerId); if (id === c.actor.id || seen.has(id)) fail("Standard whole-company sale requires distinct entitled sellers and an external buyer."); seen.add(id);
      const amount = integer(seller.amountCents, "accepted seller consideration", 0, price), a = await account(c.e, id);
      await assertNotRestricted(c, "member", id, "trading", companyId);
      sum += amount; if (amount) lines.push({ account: a.id, amount });
    }
    if (sum !== price) fail("Seller consideration must total the buyer's exact payment.");
    const ledger = post(c, "acquisition", "company_acquisition", "Consented whole-company ownership sale", lines, undefined, undefined, [], str(b.operationId));
    add(c, "DELETE FROM economy_company_roles WHERE company_id=?", companyId);
    add(c, "INSERT INTO economy_company_roles(company_id,customer_id,role) VALUES(?,?,'manager')", companyId, c.actor.id);
    add(c, "INSERT INTO company_acquisition_receipts(id,company_id,buyer_id,quote_hash,rule_id,price_cents,ledger_id,created_at) VALUES(?,?,?,?,?,?,?,?)", c.id, companyId, c.actor.id, str(b.quoteHash), rule.id, price, ledger, c.now);
    return { id: ledger, state: "committed" };
  }
  return undefined;
}
