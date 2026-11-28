import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TestD1 } from "./database";
import type { Customer, Env } from "../src/env";
import { economyCommand, companyReport } from "../src/economy/routes";
import { lookupReceivers, previewDirectPayment, publicPaymentLink, receivingCompanyView, receivingMemberView, bankIncomingView } from "../src/economy/receiving";
import { companyWorkspaceIndex } from "../src/economy/company-workspace";
import { command, post } from "../src/economy/core";
import { bankComponent } from "../src/economy/circulation";
import { fiscalCapacity } from "../src/economy/fiscal";
import { businessRevenue } from "../src/economy/business";
import { createWire, reconciliation } from "../src/banking";
import { createSession } from "../src/auth";
import worker from "../src/index";

describe("Private companies and receiving-account payments", () => {
  let db: TestD1, env: Env, alice: Customer, bob: Customer, staff: Customer, now: number, sequence: number;
  const row = (sql: string, ...args: (string | number)[]) => db.db.prepare(sql).get(...args) as any;
  const balance = (id: string) => Number(row("SELECT posted_cents FROM bank_accounts WHERE id=?", id).posted_cents);
  const cmd = (actor: Customer, action: string, input: Record<string, unknown> = {}, key = `receiving_test_${++sequence}`) => economyCommand(env, actor, key, action, input, now) as Promise<any>;
  const input = (name = "Alice Design", handle = "alice-design") => ({ name, handle, description: "Fictional design services for Joe members", consent: true });
  async function company() {
    const c = await cmd(alice, "private.create", input());
    return { ...c, receiver: (await receivingCompanyView(env, alice, c.id)).receiver };
  }
  async function pay(actor: Customer, receiver: number, amount = 10000, extra: Record<string, unknown> = {}, key?: string) {
    const body = { receivingId: receiver, amountCents: amount, description: "Agreed design service", ...extra };
    const preview = await previewDirectPayment(env, actor, body, now);
    return cmd(actor, "direct.pay", { ...body, termsHash: preview.termsHash, consent: true }, key);
  }
  async function funded() {
    const p = await cmd(staff, "policy.draft", { rules: { designVersion: "economy-v2", initialRatePpm: 10000, lendingBudgetCents: 0, redistributionBudgetCents: 0, openingGrantsEnabled: false, loans: [] } });
    await cmd(staff, "policy.approve", { id: p.id });
    await cmd(staff, "reserve.initialize");
  }
  async function rawMove(actor: Customer, from: string, to: string, amount: number) {
    return command(env, actor, `isolated_move_${++sequence}`, "isolated.test", {}, async c => { post(c, "move", "test_move", "Isolated balanced test movement", [{ account: from, amount: -amount }, { account: to, amount }]); return {}; }, now);
  }
  beforeEach(() => {
    db = new TestD1(); env = db.env(); sequence = 0; now = Math.floor(Date.now() / 1000);
    db.db.exec("INSERT INTO bank_customers(id,display_name,username,email,role) VALUES('receiving-staff','Test operator','receiving-staff','receiving-staff@example.test','operator')");
    alice = row("SELECT * FROM bank_customers WHERE id='demo-alice'");
    bob = row("SELECT * FROM bank_customers WHERE id='demo-bob'");
    staff = row("SELECT * FROM bank_customers WHERE id='receiving-staff'");
  });
  afterEach(() => { vi.unstubAllGlobals(); db.db.close(); });

  it("creates a zero-cash private company once without an IPO, capital lock, policy publication or new currency", async () => {
    const before = await bankComponent(env, now), personal = balance("demo-alice-transaction");
    const c = await cmd(alice, "private.create", input(), "private_create_once");
    expect(await cmd(alice, "private.create", input(), "private_create_once")).toEqual(c);
    const report = await companyReport(env, c.id, alice.id);
    expect(report.operatingCents).toBe(0); expect(report.lockedCapitalCents).toBe(0);
    expect(report.receivingAccountNumber).toMatch(/^JBC-\d{10}$/);
    expect(balance("demo-alice-transaction")).toBe(personal);
    expect(row("SELECT COUNT(*) AS n FROM company_capital_attributions").n).toBe(0);
    expect(row("SELECT COUNT(*) AS n FROM rule_versions WHERE state='published'").n).toBe(0);
    expect(row("SELECT exchange_asset_id FROM economy_companies WHERE id=?", c.id).exchange_asset_id).toBe(c.id);
    expect((await bankComponent(env, now)).metrics.globalCurrencyCents).toBe(before.metrics.globalCurrencyCents);
    expect(row("SELECT COUNT(*) AS n FROM private_company_profiles").n).toBe(1);
    expect((await reconciliation(env)).unbalanced_transactions).toBe(0);
  });

  it("requires explicit consent, distinct names/handles and a genuine member account", async () => {
    await expect(cmd(alice, "private.create", { ...input(), consent: false })).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    for (const handle of ["bank", "joe-banking", "2not-valid", "has space"]) await expect(cmd(alice, "private.create", input("Reserved test", handle))).rejects.toThrow();
    await expect(cmd(staff, "private.create", input())).rejects.toThrow();
    await company();
    await expect(cmd(bob, "private.create", input("alice design", "bob-company"))).rejects.toThrow(/name/);
    await expect(cmd(bob, "private.create", input("Bob Company", "ALICE-DESIGN"))).rejects.toThrow(/handle/);
    expect(row("SELECT COUNT(*) AS n FROM private_company_profiles").n).toBe(1);
  });

  it("finds public receiving details by number, company name or @handle without revealing finances or ownership records", async () => {
    const c = await company();
    for (const query of [c.receiver.accountNumber, c.receiver.accountNumber.toLowerCase().replaceAll("-", " "), "Alice Design", "@ALICE-DESIGN"]) {
      const results = await lookupReceivers(env, query); expect(results).toHaveLength(1); expect(results[0]).toEqual(c.receiver);
      expect(results[0]).not.toHaveProperty("owner_id"); expect(results[0]).not.toHaveProperty("posted_cents");
    }
    expect(await lookupReceivers(env, "%_")).toEqual([]);
    expect((await lookupReceivers(env, "Joe Banking"))[0].accountNumber).toBe("JBB-0000000001");
    await expect(receivingCompanyView(env, bob, c.id)).rejects.toMatchObject({ code: "MANAGER_REQUIRED" });
    await expect(companyReport(env, c.id, bob.id)).rejects.toThrow();
    db.db.prepare("UPDATE economy_companies SET state='suspended' WHERE id=?").run(c.id);
    expect(await lookupReceivers(env, c.receiver.accountNumber)).toEqual([]);
    await expect(previewDirectPayment(env, bob, { receivingId: c.receiver.id, amountCents: 10, description: "No frozen merchant" }, now)).rejects.toMatchObject({ code: "RECEIVER_UNAVAILABLE" });
  });

  it("keeps private-company management available when JoeSE is unreachable and hides it from other members", async () => {
    const c = await company(); env.JOESE_API_URL = "http://127.0.0.1:8787"; env.JOESE_LOCAL_SERVICE_SECRET = "synthetic-service-secret-for-test-only-000";
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("Simulated exchange outage"); }));
    const own = await companyWorkspaceIndex(env, alice, companyReport), other = await companyWorkspaceIndex(env, bob, companyReport);
    expect(own.companies.map(x => x.id)).toEqual([c.id]); expect(own.companies[0].companyKind).toBe("private");
    expect(own.companies[0].canPublish).toBe(false); expect(own.exchangeUnavailable).toBeTruthy(); expect(other.companies).toEqual([]);
  });

  it("previews exact terms, transfers member cash into company cash once and counts only sales as revenue", async () => {
    const c = await company(), b0 = balance("demo-bob-transaction"), total = (await bankComponent(env, now)).metrics.globalCurrencyCents;
    const paid = await pay(bob, c.receiver.id, 12000, {}, "payment_once");
    expect(await pay(bob, c.receiver.id, 12000, {}, "payment_once")).toEqual(paid);
    expect(balance("demo-bob-transaction")).toBe(b0 - 12000); expect(balance(`company:${c.id}:operating`)).toBe(12000);
    expect(await businessRevenue({ e: env }, c.id)).toEqual({ gross: 12000, refunds: 0, net: 12000 });
    expect((await bankComponent(env, now)).metrics.globalCurrencyCents).toBe(total);
    expect((await receivingMemberView(env, alice)).payments).toHaveLength(0); expect((await receivingMemberView(env, bob)).payments).toHaveLength(1);
    expect((await receivingCompanyView(env, alice, c.id)).payments[0].payer_name).toBe("Bob Joe");
  });

  it("rejects stale confirmation, changed terms, missing consent, overdrafts and held personal funds", async () => {
    const c = await company(), body = { receivingId: c.receiver.id, amountCents: 10000, description: "Specific service" }, p = await previewDirectPayment(env, bob, body, now);
    await expect(cmd(bob, "direct.pay", { ...body, amountCents: 20000, termsHash: p.termsHash, consent: true })).rejects.toMatchObject({ code: "TERMS_CHANGED" });
    await expect(cmd(bob, "direct.pay", { ...body, termsHash: p.termsHash, consent: false })).rejects.toMatchObject({ code: "TERMS_CHANGED" });
    await expect(pay(bob, c.receiver.id, 1000001)).rejects.toMatchObject({ code: "INSUFFICIENT_FUNDS" });
    await createWire(env, bob.id, "hold_before_company_pay", alice.id, 999999, "Existing protected wire");
    await expect(pay(bob, c.receiver.id, 2)).rejects.toMatchObject({ code: "INSUFFICIENT_FUNDS" });
    expect(row("SELECT COUNT(*) AS n FROM direct_payments").n).toBe(0);
  });

  it("permits only the private owner to contribute operating cash and does not treat capital as income or customer refunds", async () => {
    const c = await company();
    const contribution = await pay(alice, c.receiver.id, 20000, { kind: "owner_funding" });
    await expect(pay(bob, c.receiver.id, 100, { kind: "owner_funding" })).rejects.toMatchObject({ code: "OWNER_REQUIRED" });
    expect((await businessRevenue({ e: env }, c.id)).net).toBe(0);
    expect((await companyReport(env, c.id, alice.id)).operatingCents).toBe(20000);
    await expect(cmd(alice, "direct.refund", { id: contribution.id, reason: "Not a sale" })).rejects.toThrow(/contributions/);
    expect(row("SELECT COUNT(*) AS n FROM economy_income_events").n).toBe(0);
  });

  it("serializes competing payments against one balance without creating an overdraft or a second receipt", async () => {
    const c = await company();
    const results = await Promise.allSettled([pay(bob, c.receiver.id, 1000000, {}, "concurrent_payment_a"), pay(bob, c.receiver.id, 1000000, {}, "concurrent_payment_b")]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(balance("demo-bob-transaction")).toBe(0); expect(balance(`company:${c.id}:operating`)).toBe(1000000);
    expect(row("SELECT COUNT(*) AS n FROM direct_payments").n).toBe(1);
    expect((await reconciliation(env)).unbalanced_transactions).toBe(0);
  });

  it("applies existing scoped member cash restrictions to direct payments and preserves a company refund while its cash is restricted", async () => {
    const c = await company();
    // Existing enforcement records are an isolated prerequisite, not approvals in the working database.
    db.db.prepare("INSERT INTO rule_versions(id,layer,version,title,content,terms_hash,config_json,created_by,created_at) VALUES('fixture-law','JUTL',1,'Fixture','Fixture','fixture-hash','{}',?,?)").run(staff.id, now);
    db.db.prepare("INSERT INTO financial_cases(id,respondent_type,respondent_id,article,investigator_id,conduct_reference,conduct_at,allegations,evidence_summary,counter_evidence,rule_id,opened_at,state) VALUES('fixture-case','member',?,'2.01',?,'fixture-incident',?,'Fixture','Fixture','Fixture','fixture-law',?,'open')").run(bob.id, staff.id, now, now);
    const restrict = (id: string, type: string, subject: string) => db.db.prepare("INSERT INTO financial_restrictions(id,case_id,subject_type,subject_id,kind,scope,starts_at,imposed_by,reasons) VALUES(?,'fixture-case',?,?,'fixture','cash',?,?,'Isolated scope test')").run(id, type, subject, now, staff.id);
    restrict("payer-restricted", "member", bob.id);
    await expect(pay(bob, c.receiver.id, 100)).rejects.toMatchObject({ code: "ACTION_RESTRICTED" });
    db.db.prepare("UPDATE financial_restrictions SET released_at=? WHERE id='payer-restricted'").run(now);
    const p = await pay(bob, c.receiver.id, 100);
    restrict("company-restricted", "company", c.id);
    expect((await cmd(alice, "direct.refund", { id: p.id, reason: "Still owed while restricted" })).state).toBe("pending");
    expect(balance(`company:${c.id}:operating`)).toBe(100);
    db.db.prepare("UPDATE financial_restrictions SET released_at=? WHERE id='company-restricted'").run(now);
    expect((await cmd(alice, "direct.refund", { id: p.id, reason: "After restriction released" })).state).toBe("paid");
  });

  it("funds independently approved private-company work from verified owner contributions without a listing or a fictional revenue entry", async () => {
    const c = await company(); await pay(alice, c.receiver.id, 50000, { kind: "owner_funding" });
    await expect(cmd(alice, "work.offer", { companyId: c.id })).rejects.toMatchObject({ code: "EFFECTIVE_POLICY_REQUIRED" });
    db.db.exec("INSERT INTO bank_customers(id,display_name,username,email,role) VALUES('payroll-reviewer','Reviewer','payroll-reviewer','reviewer@example.test','operator')");
    const reviewer = row("SELECT * FROM bank_customers WHERE id='payroll-reviewer'") as Customer;
    for (const [actor, permission] of [[staff.id, "rules.edit"], [staff.id, "rules.publish"], [reviewer.id, "rules.approve"], [reviewer.id, "company.payroll.approve"]]) db.db.prepare("INSERT INTO governance_grants(actor_id,permission,granted_by,granted_at,evidence) VALUES(?,?,?,?,?)").run(actor, permission, staff.id, now, "Isolated acceptance fixture");
    const rule = await cmd(staff, "rule.draft", { layer: "JUEP", title: "Test private work", content: "Complete isolated test policy", config: { features: { capitalPayroll: true }, capitalPayrollMaximumCents: 50000 } });
    await cmd(reviewer, "rule.approve", { id: rule.id, termsHash: rule.termsHash, confirm: true });
    await cmd(staff, "rule.publish", { id: rule.id, termsHash: rule.termsHash, confirm: true, effectiveAt: now, publicLocation: `${env.APP_ORIGIN}/rules` });
    const w = await cmd(alice, "work.offer", { companyId: c.id, employeeId: bob.id, sourceType: "operating_capital", amountCents: 10000, startsAt: now, endsAt: now + 60, dueAt: now + 120, description: "Specific accepted test work" });
    await cmd(reviewer, "work.approve", { id: w.id, evidence: "Independent proof of genuine work and funding" });
    await cmd(bob, "work.accept", { id: w.id, termsHash: w.termsHash, consent: true });
    now += 60; expect((await cmd(alice, "work.pay", { id: w.id, evidence: "Delivered work reviewed" })).state).toBe("paid");
    expect(balance(`company:${c.id}:operating`)).toBe(40000); expect((await businessRevenue({ e: env }, c.id)).gross).toBe(0);
    expect((await companyReport(env, c.id, alice.id)).wagesCents).toBe(10000);
    expect(row("SELECT COUNT(*) AS n FROM company_capital_attributions").n).toBe(0);
  });

  it("makes immutable fixed-price links public but requires manager authority, live terms and customer confirmation to pay", async () => {
    const c = await company();
    await expect(cmd(bob, "paylink.create", { companyId: c.id, title: "Logo", terms: "Delivery and original-payer refund", amountCents: 5000 })).rejects.toMatchObject({ code: "MANAGER_REQUIRED" });
    const l = await cmd(alice, "paylink.create", { companyId: c.id, title: "Logo", terms: "Delivery and original-payer refund", amountCents: 5000, expiresAt: now + 120 });
    expect(l.url).toBe(`${env.APP_ORIGIN}/pay/${l.id}`);
    const publicResponse = await worker.fetch(new Request(`${env.APP_ORIGIN}/v1/payment-links/${l.id}`), env);
    expect(publicResponse.status).toBe(200); expect((await publicResponse.json() as any).data.receiver.name).toBe("Alice Design");
    expect(row("SELECT COUNT(*) AS n FROM direct_payments").n).toBe(0);
    await expect(pay(bob, c.receiver.id, 6000, { linkId: l.id })).rejects.toMatchObject({ code: "TERMS_CHANGED" });
    await expect(publicPaymentLink(env, l.id, now + 120)).rejects.toMatchObject({ code: "PAYMENT_LINK_UNAVAILABLE" });
    expect(() => db.db.prepare("UPDATE company_payment_links SET amount_cents=1 WHERE id=?").run(l.id)).toThrow(/IMMUTABLE/);
    await pay(bob, c.receiver.id, 5000, { linkId: l.id });
    const quote = await previewDirectPayment(env, bob, { linkId: l.id }, now);
    await cmd(alice, "paylink.disable", { id: l.id });
    await expect(cmd(bob, "direct.pay", { linkId: l.id, termsHash: quote.termsHash, consent: true })).rejects.toMatchObject({ code: "PAYMENT_LINK_UNAVAILABLE" });
    expect((await receivingMemberView(env, bob)).payments).toHaveLength(1);
  });

  it("refunds only the original customer once, restores both balances, reverses revenue and protects the original receipt", async () => {
    const c = await company(), b0 = balance("demo-bob-transaction"), p = await pay(bob, c.receiver.id);
    await expect(cmd(bob, "direct.refund", { id: p.id, reason: "Unapproved self-refund" })).rejects.toMatchObject({ code: "MANAGER_REQUIRED" });
    expect((await cmd(alice, "direct.refund", { id: p.id, reason: "Cancelled original order" })).state).toBe("paid");
    expect((await cmd(alice, "direct.refund", { id: p.id, reason: "Retry with another key" })).state).toBe("paid");
    expect(balance("demo-bob-transaction")).toBe(b0); expect(balance(`company:${c.id}:operating`)).toBe(0);
    expect(await businessRevenue({ e: env }, c.id)).toEqual({ gross: 10000, refunds: 10000, net: 0 });
    expect(row("SELECT COUNT(*) AS n FROM direct_payment_refunds").n).toBe(1);
    expect(() => db.db.prepare("UPDATE direct_payments SET amount_cents=1 WHERE id=?").run(p.id)).toThrow(/IMMUTABLE/);
    expect(() => db.db.exec("DELETE FROM direct_payment_refunds")).toThrow(/IMMUTABLE/);
    expect((await reconciliation(env)).unbalanced_transactions).toBe(0);
  });

  it("retains an underfunded refund as a protected company obligation and pays it after actual funding arrives", async () => {
    const c = await company(), p = await pay(bob, c.receiver.id);
    await rawMove(alice, `company:${c.id}:operating`, "demo-alice-transaction", 10000);
    expect((await cmd(alice, "direct.refund", { id: p.id, reason: "Original service was not delivered" })).state).toBe("pending");
    expect(row("SELECT committed_cents FROM company_spending_balances WHERE company_id=?", c.id).committed_cents).toBe(10000);
    await pay(alice, c.receiver.id, 10000, { kind: "owner_funding" });
    await expect(rawMove(alice, `company:${c.id}:operating`, "demo-alice-transaction", 1)).rejects.toMatchObject({ code: "INSUFFICIENT_FUNDS" });
    expect((await cmd(alice, "direct.refund", { id: p.id, reason: "Retry after funding" })).state).toBe("paid");
    expect(row("SELECT committed_cents FROM company_spending_balances WHERE company_id=?", c.id).committed_cents).toBe(0);
  });

  it("receives fallback bank payments with a required reference without settling debt, creating income or adding spendable fiscal headroom", async () => {
    await funded(); const bank = (await receivingMemberView(env, alice)).bank, r0 = balance("economy-reserve"), a0 = balance("demo-alice-transaction"), capacity = await fiscalCapacity({ e: env });
    await expect(pay(alice, bank.id)).rejects.toThrow(/reference/);
    const p = await pay(alice, bank.id, 10000, { reference: "Support case manual-123" });
    expect(balance("economy-reserve")).toBe(r0 + 10000); expect(balance("demo-alice-transaction")).toBe(a0 - 10000);
    const after = await fiscalCapacity({ e: env }); expect(after.eligibleCents).toBe(capacity.eligibleCents); expect(after.headroomCents).toBe(capacity.headroomCents); expect(after.unallocatedBankReceiptsCents).toBe(10000);
    expect(row("SELECT COUNT(*) AS n FROM bank_loan_payments").n).toBe(0); expect(row("SELECT COUNT(*) AS n FROM tax_collections").n).toBe(0);
    await expect(bankIncomingView(env, alice)).rejects.toMatchObject({ code: "OPERATOR_REQUIRED" });
    await expect(cmd(alice, "direct.bank_review", { id: p.id, note: "Cannot review own payment" })).rejects.toMatchObject({ code: "OPERATOR_REQUIRED" });
    await cmd(staff, "direct.bank_review", { id: p.id, note: "Original reference checked; no automatic debt allocation" });
    const inbox = await bankIncomingView(env, staff); expect(inbox.unallocatedCents).toBe(10000); expect(inbox.payments[0].reviews).toHaveLength(1);
    await expect(rawMove(staff, "economy-reserve", "demo-bob-transaction", r0 + 1)).rejects.toMatchObject({ code: "INSUFFICIENT_FUNDS" });
    expect((await cmd(staff, "direct.refund", { id: p.id, reason: "Return manual receipt to original sender" })).state).toBe("paid");
    expect(balance("economy-reserve")).toBe(r0); expect(balance("demo-alice-transaction")).toBe(a0);
    expect((await bankIncomingView(env, staff)).unallocatedCents).toBe(0);
  });

  it("requires a session, exact origin and CSRF for receiving previews and never trusts a browser-supplied payer identity", async () => {
    const c = await company(), cookie = (await createSession(env, bob.id, "demo")).split(";")[0];
    const session = await worker.fetch(new Request(`${env.APP_ORIGIN}/v1/auth/session`, { headers: { cookie } }), env);
    const csrf = (await session.json() as any).data.csrf_token;
    const call = (path: string, body?: unknown, extra: Record<string, string> = {}) => worker.fetch(new Request(`${env.APP_ORIGIN}/v1${path}`, { method: body ? "POST" : "GET", headers: { cookie, origin: env.APP_ORIGIN, "content-type": "application/json", "x-csrf-token": csrf, "idempotency-key": "receiving_api_once", ...extra }, body: body ? JSON.stringify(body) : undefined }), env);
    expect((await call("/economy/receiving/lookup?query=Alice", undefined, { cookie: "" })).status).toBe(401);
    const body = { receivingId: c.receiver.id, amountCents: 100, description: "Test service", payerId: alice.id };
    expect((await call("/economy/receiving/preview", body, { "x-csrf-token": "wrong" })).status).toBe(403);
    expect((await call("/economy/receiving/preview", body, { origin: "https://untrusted.test" })).status).toBe(403);
    const preview = (await (await call("/economy/receiving/preview", body)).json() as any).data;
    const a0 = balance("demo-alice-transaction"), b0 = balance("demo-bob-transaction");
    const result = await call("/economy/commands", { action: "direct.pay", input: { ...body, termsHash: preview.termsHash, consent: true, actorId: alice.id } });
    expect(result.status).toBe(200); expect(balance("demo-alice-transaction")).toBe(a0); expect(balance("demo-bob-transaction")).toBe(b0 - 100);
    expect((await call(`/economy/receiving/companies/${c.id}`)).status).toBe(403);
  });
});
