import { describe, expect, it } from "vitest";
import { TestD1 } from "./database";
import worker from "../src/index";
import { createSession } from "../src/auth";
import { reconciliation } from "../src/banking";
import { bankComponent } from "../src/economy/circulation";
import { clearDueTransfers, coreReconciliation } from "../src/transactions/transfers";
import { markOverdueBills } from "../src/transactions/bills";
import { getTransactionConfig, updateTransactionConfig } from "../src/transactions/config";

function parseCookie(setCookie: string) {
  return setCookie.split(";")[0];
}

async function loginAs(d1: TestD1, customerId: string) {
  const cookieHeader = parseCookie(await createSession(d1.env(), customerId, "demo", undefined, 3600));
  const res = await worker.fetch(
    new Request("http://127.0.0.1:4180/v1/auth/session", {
      headers: { cookie: cookieHeader },
    }),
    d1.env(),
  );
  const body = (await res.json()) as { data: { csrf_token: string } };
  return { cookie: cookieHeader, csrf: body.data.csrf_token };
}

async function v1(
  d1: TestD1,
  auth: { cookie: string; csrf: string },
  method: string,
  path: string,
  body?: unknown,
  key?: string,
) {
  const res = await worker.fetch(
    new Request(`http://127.0.0.1:4180${path}`, {
      method,
      headers: {
        cookie: auth.cookie,
        ...(method !== "GET"
          ? {
              origin: "http://127.0.0.1:4180",
              "x-csrf-token": auth.csrf,
              "content-type": "application/json",
            }
          : {}),
        ...(key ? { "idempotency-key": key } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
    d1.env(),
  );
  return { status: res.status, json: (await res.json()) as { data?: any; error?: { code: string; message: string } } };
}

async function v2(
  d1: TestD1,
  apiKey: string,
  method: string,
  path: string,
  body?: unknown,
  key?: string,
) {
  const res = await worker.fetch(
    new Request(`http://127.0.0.1:4180${path}`, {
      method,
      headers: {
        authorization: `Bearer ${apiKey}`,
        ...(method !== "GET" ? { "content-type": "application/json" } : {}),
        ...(key ? { "idempotency-key": key } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
    d1.env(),
  );
  return { status: res.status, json: (await res.json()) as { data?: any; error?: { code: string; message: string } } };
}

async function setupAdminAndCompany(d1: TestD1) {
  await d1.db.exec(`
    INSERT INTO bank_customers (id, display_name, username, email, role, status)
    VALUES ('admin-1', 'Bank Admin', 'bankadmin', 'admin@example.test', 'administrator', 'active');
    INSERT INTO economy_companies (id, exchange_asset_id, state, display_name)
    VALUES ('comp-joeshop', 'comp-joeshop', 'active', 'Joe Shop');
    INSERT INTO bank_accounts (id, customer_id, account_kind, posted_cents)
    VALUES ('company:comp-joeshop:operating', NULL, 'internal_clearing', 0);
    INSERT INTO economy_accounts (account_id, company_id, purpose)
    VALUES ('company:comp-joeshop:operating', 'comp-joeshop', 'company_operating');
    INSERT INTO economy_company_roles (company_id, customer_id, role)
    VALUES ('comp-joeshop', 'demo-bob', 'manager');
    INSERT INTO bank_accounts (id, customer_id, account_kind, posted_cents)
    VALUES ('economy-reserve', NULL, 'internal_clearing', 0);
    INSERT INTO economy_accounts (account_id, company_id, purpose)
    VALUES ('economy-reserve', NULL, 'bank_reserve');
  `);
}

describe("Reformed JoeBank Transaction System", () => {
  it("supports multi-account creation, routable numbers, limits, freeze/close, and clean reconciliation", async () => {
    const d1 = new TestD1(true, true);
    await setupAdminAndCompany(d1);
    const alice = await loginAs(d1, "demo-alice");
    const admin = await loginAs(d1, "admin-1");

    // Existing primary accounts auto-registered with JBP- and JBC- numbers
    const aliceAccounts = await v1(d1, alice, "GET", "/v1/core/accounts");
    expect(aliceAccounts.status).toBe(200);
    expect(aliceAccounts.json.data).toHaveLength(1);
    expect(aliceAccounts.json.data[0].accountNumber).toMatch(/^JBP-\d{10}$/);
    expect(aliceAccounts.json.data[0].isPrimary).toBe(true);
    expect(aliceAccounts.json.data[0].postedCents).toBe(1000000);

    // Create a second account (savings/reserve) for Alice
    const second = await v1(d1, alice, "POST", "/v1/core/accounts", {
      ownerType: "member",
      ownerId: "demo-alice",
      accountType: "savings",
      label: "Vacation Savings",
    });
    expect(second.status).toBe(201);
    expect(second.json.data.accountNumber).toMatch(/^JBP-\d{10}$/);
    expect(second.json.data.isPrimary).toBe(false);

    // Safe public resolve does not expose balance
    const resolved = await v1(d1, alice, "GET", `/v1/core/accounts/resolve?accountNumber=${second.json.data.accountNumber}`);
    expect(resolved.status).toBe(200);
    expect(resolved.json.data.ownerName).toBe("Alice Joe");
    expect(resolved.json.data.postedCents).toBeUndefined();

    // Own-account internal transfer settles instantly by default
    const primaryNum = aliceAccounts.json.data[0].accountNumber;
    const secondaryNum = second.json.data.accountNumber;
    const internalTx = await v1(
      d1,
      alice,
      "POST",
      "/v1/core/transfers",
      {
        sourceAccountNumber: primaryNum,
        destinationAccountNumber: secondaryNum,
        amountCents: 25000,
        memo: "Save for trip",
      },
      "internal-xfer-001",
    );
    expect(internalTx.status).toBe(201);
    expect(internalTx.json.data.status).toBe("settled");
    expect(internalTx.json.data.transactionNumber).toMatch(/^JBT-\d{10}$/);

    // Cannot close non-empty account
    const closeNonEmpty = await v1(d1, alice, "PATCH", `/v1/core/accounts/${secondaryNum}`, { status: "closed" });
    expect(closeNonEmpty.status).toBe(409);

    // Cannot close primary account
    const closePrimary = await v1(d1, alice, "PATCH", `/v1/core/accounts/${primaryNum}`, { status: "closed" });
    expect(closePrimary.status).toBe(409);

    // Enforce configurable maxAccountsPerMember limit
    await v1(d1, admin, "PATCH", "/v1/core/config", { maxAccountsPerMember: 2 });
    const overLimit = await v1(d1, alice, "POST", "/v1/core/accounts", {
      ownerType: "member",
      accountType: "reserve",
      label: "Too Many",
    });
    expect(overLimit.status).toBe(409);
    expect(overLimit.json.error?.code).toBe("ACCOUNT_LIMIT_REACHED");

    // Monetary classification stays complete & reconciliation is clean
    const comp = await bankComponent(d1.env(), Math.floor(Date.now() / 1000));
    expect(comp.metrics.unknownMonetaryAccountCount).toBe(0);
    expect(comp.metrics.classificationState).toBe("complete");
    expect(comp.monetaryBuckets.D).toBe(25000);

    const rec = await reconciliation(d1.env());
    expect(rec.unbalanced_transactions).toBe(0);
    expect(rec.projection_mismatches).toBe(0);
    expect(rec.negative_available_accounts).toBe(0);
    const coreRec = await coreReconciliation(d1.env());
    expect(coreRec.transfers_pending_without_hold).toBe(0);
    expect(coreRec.transfers_settled_without_ledger).toBe(0);
  });

  it("enforces delayed settlement, holds, pending_in_cents, sender cancel, receiver void, and fees", async () => {
    const d1 = new TestD1(true, true);
    await setupAdminAndCompany(d1);
    const alice = await loginAs(d1, "demo-alice");
    const bob = await loginAs(d1, "demo-bob");
    const admin = await loginAs(d1, "admin-1");

    const aliceNum = (await v1(d1, alice, "GET", "/v1/core/accounts")).json.data[0].accountNumber;
    const bobAccounts = (await v1(d1, bob, "GET", "/v1/core/accounts")).json.data;
    const shopNum = bobAccounts.find((a: any) => a.ownerType === "company").accountNumber;
    const bobNum = bobAccounts.find((a: any) => a.ownerType === "member").accountNumber;

    // Standard transfer defaults to 48h delayed settlement
    const t0 = Math.floor(Date.now() / 1000);
    const pendingRes = await v1(
      d1,
      alice,
      "POST",
      "/v1/core/transfers",
      {
        sourceAccountNumber: aliceNum,
        destinationAccountNumber: shopNum,
        amountCents: 600000,
        memo: "Order #42",
        externalReference: "ORD-42",
        metadata: { orderId: 42 },
      },
      "delayed-xfer-001",
    );
    expect(pendingRes.status).toBe(201);
    expect(pendingRes.json.data.status).toBe("pending");
    expect(pendingRes.json.data.settleAt).toBeGreaterThanOrEqual(t0 + 172790);

    // Idempotent replay returns same transfer without double debit
    const replay = await v1(
      d1,
      alice,
      "POST",
      "/v1/core/transfers",
      { sourceAccountNumber: aliceNum, destinationAccountNumber: shopNum, amountCents: 600000 },
      "delayed-xfer-001",
    );
    expect(replay.status).toBe(200);
    expect(replay.json.data.transactionNumber).toBe(pendingRes.json.data.transactionNumber);

    // Alice's available balance drops while posted stays 1000000
    const aliceAfter = (await v1(d1, alice, "GET", `/v1/core/accounts/${aliceNum}`)).json.data;
    expect(aliceAfter.postedCents).toBe(1000000);
    expect(aliceAfter.heldCents).toBe(600000);
    expect(aliceAfter.availableCents).toBe(400000);

    // Double-spend prevented
    const doubleSpend = await v1(
      d1,
      alice,
      "POST",
      "/v1/core/transfers",
      { sourceAccountNumber: aliceNum, destinationAccountNumber: bobNum, amountCents: 500000 },
      "delayed-xfer-002",
    );
    expect(doubleSpend.status).toBe(409);
    expect(doubleSpend.json.error?.code).toBe("INSUFFICIENT_FUNDS");

    // Shop sees pending_in_cents
    const shopBefore = (await v1(d1, bob, "GET", `/v1/core/accounts/${shopNum}`)).json.data;
    expect(shopBefore.postedCents).toBe(0);
    expect(shopBefore.pendingInCents).toBe(600000);

    // Cron before settle_at does not settle it
    await clearDueTransfers(d1.env(), t0 + 3600);
    expect((await v1(d1, alice, "GET", `/v1/core/transfers/${pendingRes.json.data.transactionNumber}`)).json.data.status).toBe("pending");

    // Cron at settle_at settles it atomically
    await clearDueTransfers(d1.env(), pendingRes.json.data.settleAt + 1);
    const settledTx = (await v1(d1, alice, "GET", `/v1/core/transfers/${pendingRes.json.data.transactionNumber}`)).json.data;
    expect(settledTx.status).toBe("settled");
    expect(settledTx.ledgerTransactionId).toBeTruthy();

    const shopAfter = (await v1(d1, bob, "GET", `/v1/core/accounts/${shopNum}`)).json.data;
    expect(shopAfter.postedCents).toBe(600000);
    expect(shopAfter.pendingInCents).toBe(0);

    // Sender cancel & receiver void on pending transfer release hold
    const p2 = (
      await v1(
        d1,
        alice,
        "POST",
        "/v1/core/transfers",
        { sourceAccountNumber: aliceNum, destinationAccountNumber: shopNum, amountCents: 5000 },
        "cancel-test-001",
      )
    ).json.data;
    const cancelled = await v1(d1, alice, "POST", `/v1/core/transfers/${p2.transactionNumber}/cancel`, { reason: "Changed mind" });
    expect(cancelled.status).toBe(200);
    expect(cancelled.json.data.status).toBe("cancelled");

    const p3 = (
      await v1(
        d1,
        alice,
        "POST",
        "/v1/core/transfers",
        { sourceAccountNumber: aliceNum, destinationAccountNumber: shopNum, amountCents: 5000 },
        "void-test-001",
      )
    ).json.data;
    const voided = await v1(d1, bob, "POST", `/v1/core/transfers/${p3.transactionNumber}/cancel`, { reason: "Out of stock" });
    expect(voided.status).toBe(200);
    expect(voided.json.data.status).toBe("cancelled");

    // Configurable fee routed to economy-reserve
    await v1(d1, admin, "PATCH", "/v1/core/config", { transferFeeBps: 100, instantFeeFlatCents: 50 });
    const feeTx = await v1(
      d1,
      alice,
      "POST",
      "/v1/core/transfers",
      {
        sourceAccountNumber: aliceNum,
        destinationAccountNumber: shopNum,
        amountCents: 10000,
        settlementMode: "instant",
      },
      "fee-test-001",
    );
    expect(feeTx.status).toBe(201);
    expect(feeTx.json.data.feeCents).toBe(150);
    const reserve = await d1.env().DB.prepare("SELECT posted_cents FROM bank_accounts WHERE id = 'economy-reserve'").first<{ posted_cents: number }>();
    expect(reserve?.posted_cents).toBe(150);
  });

  it("supports receiver-initiated partial/full refunds and preserves immutable ledger", async () => {
    const d1 = new TestD1(true, true);
    await setupAdminAndCompany(d1);
    const alice = await loginAs(d1, "demo-alice");
    const bob = await loginAs(d1, "demo-bob");

    const aliceNum = (await v1(d1, alice, "GET", "/v1/core/accounts")).json.data[0].accountNumber;
    const shopNum = (await v1(d1, bob, "GET", "/v1/core/accounts")).json.data.find((a: any) => a.ownerType === "company").accountNumber;

    const payment = (
      await v1(
        d1,
        alice,
        "POST",
        "/v1/core/transfers",
        { sourceAccountNumber: aliceNum, destinationAccountNumber: shopNum, amountCents: 20000, settlementMode: "instant" },
        "refund-orig-001",
      )
    ).json.data;

    // Sender cannot refund their own outgoing payment
    const senderAttempt = await v1(d1, alice, "POST", `/v1/core/transfers/${payment.transactionNumber}/refund`, { reason: "Unauthorized" }, "refund-bad-001");
    expect(senderAttempt.status).toBe(403);

    // Partial refund by receiver (Joe Shop)
    const partial = await v1(
      d1,
      bob,
      "POST",
      `/v1/core/transfers/${payment.transactionNumber}/refund`,
      { amountCents: 8000, reason: "Item damaged" },
      "refund-part-001",
    );
    expect(partial.status).toBe(201);
    expect(partial.json.data.status).toBe("settled");
    expect((await v1(d1, bob, "GET", `/v1/core/transfers/${payment.transactionNumber}`)).json.data.status).toBe("partially_refunded");

    // Cannot exceed remaining refundable amount (12000)
    const tooMuch = await v1(
      d1,
      bob,
      "POST",
      `/v1/core/transfers/${payment.transactionNumber}/refund`,
      { amountCents: 13000, reason: "Over refund" },
      "refund-over-001",
    );
    expect(tooMuch.status).toBe(409);
    expect(tooMuch.json.error?.code).toBe("REFUND_EXCEEDS_ORIGINAL");

    // Cannot refund a refund
    const refundOfRefund = await v1(
      d1,
      alice,
      "POST",
      `/v1/core/transfers/${partial.json.data.transactionNumber}/refund`,
      { reason: "Nested" },
      "refund-nested-001",
    );
    expect(refundOfRefund.status).toBe(400);

    // Final remaining refund marks original as reversed
    const rest = await v1(
      d1,
      bob,
      "POST",
      `/v1/core/transfers/${payment.transactionNumber}/refund`,
      { reason: "Rest of order" },
      "refund-part-002",
    );
    expect(rest.status).toBe(201);
    expect((await v1(d1, bob, "GET", `/v1/core/transfers/${payment.transactionNumber}`)).json.data.status).toBe("reversed");

    // Balances fully restored & reconciliation clean
    expect((await v1(d1, alice, "GET", `/v1/core/accounts/${aliceNum}`)).json.data.postedCents).toBe(1000000);
    expect((await v1(d1, bob, "GET", `/v1/core/accounts/${shopNum}`)).json.data.postedCents).toBe(0);
    const rec = await reconciliation(d1.env());
    expect(rec.unbalanced_transactions).toBe(0);
    expect(rec.projection_mismatches).toBe(0);
  });

  it("handles billing lifecycle tied to delayed settlement and overdue transitions", async () => {
    const d1 = new TestD1(true, true);
    await setupAdminAndCompany(d1);
    const alice = await loginAs(d1, "demo-alice");
    const bob = await loginAs(d1, "demo-bob");
    const aliceNum = (await v1(d1, alice, "GET", "/v1/core/accounts")).json.data[0].accountNumber;
    const shopNum = (await v1(d1, bob, "GET", "/v1/core/accounts")).json.data.find((a: any) => a.ownerType === "company").accountNumber;
    const now = Math.floor(Date.now() / 1000);

    // Create draft bill with line items
    const bill = await v1(d1, bob, "POST", "/v1/core/bills", {
      issuerAccountNumber: shopNum,
      recipientType: "member",
      recipientId: "demo-alice",
      title: "Joe Shop Invoice",
      dueAt: now + 3600,
      lines: [
        { description: "Coffee Beans", quantity: 2, unitAmountCents: 1500 },
        { description: "Mug", quantity: 1, unitAmountCents: 1000 },
      ],
    });
    expect(bill.status).toBe(201);
    expect(bill.json.data.status).toBe("draft");
    expect(bill.json.data.amountCents).toBe(4000);

    // Issue bill -> open
    const issued = await v1(d1, bob, "POST", `/v1/core/bills/${bill.json.data.billNumber}/issue`, {});
    expect(issued.json.data.status).toBe("open");

    // Mark overdue when past dueAt
    await markOverdueBills(d1.env(), now + 7200);
    expect((await v1(d1, bob, "GET", `/v1/core/bills/${bill.json.data.billNumber}`)).json.data.status).toBe("overdue");

    // Pay overdue bill with delayed settlement -> payment_pending
    const paid = await v1(
      d1,
      alice,
      "POST",
      `/v1/core/bills/${bill.json.data.billNumber}/pay`,
      { sourceAccountNumber: aliceNum, settlementMode: "standard" },
      "bill-pay-001",
    );
    expect(paid.status).toBe(201);
    expect(paid.json.data.bill.status).toBe("payment_pending");
    expect(paid.json.data.transfer.status).toBe("pending");

    // Once transfer clears, bill automatically becomes paid
    await clearDueTransfers(d1.env(), paid.json.data.transfer.settleAt + 1);
    expect((await v1(d1, bob, "GET", `/v1/core/bills/${bill.json.data.billNumber}`)).json.data.status).toBe("paid");
    expect((await v1(d1, bob, "GET", `/v1/core/accounts/${shopNum}`)).json.data.postedCents).toBe(4000);
  });

  it("enables autonomous headless company operations via scoped service credentials with budgets", async () => {
    const d1 = new TestD1(true, true);
    await setupAdminAndCompany(d1);
    const alice = await loginAs(d1, "demo-alice");
    const bob = await loginAs(d1, "demo-bob");
    const aliceNum = (await v1(d1, alice, "GET", "/v1/core/accounts")).json.data[0].accountNumber;
    const shopNum = (await v1(d1, bob, "GET", "/v1/core/accounts")).json.data.find((a: any) => a.ownerType === "company").accountNumber;

    // Create a second company account outside credential scope
    const shopReserve = (
      await v1(d1, bob, "POST", "/v1/core/accounts", {
        ownerType: "company",
        ownerId: "comp-joeshop",
        accountType: "reserve",
        label: "Shop Reserve",
      })
    ).json.data;

    // Create scoped credential limited to shopNum only
    const cred = await v1(d1, bob, "POST", "/v1/core/credentials", {
      name: "Joe Shop Backend",
      ownerType: "company",
      ownerId: "comp-joeshop",
      allowedAccountNumbers: [shopNum],
      scopes: ["core:accounts:read", "core:transfers:read", "core:transfers:write", "core:refunds:write", "core:bills:read", "core:bills:write", "core:events:read"],
      maxTransferCents: 10000,
      dailyBudgetCents: 15000,
    });
    expect(cred.status).toBe(201);
    const apiKey = cred.json.data.apiKey;
    expect(apiKey).toMatch(/^jbk_live_/);

    // Credential cannot read reserve account outside allowedAccountNumbers
    const deniedAcct = await v2(d1, apiKey, "GET", `/v2/core/accounts/${shopReserve.accountNumber}`);
    expect(deniedAcct.status).toBe(403);

    // Credential can issue a bill to Alice autonomously
    const bill = await v2(d1, apiKey, "POST", "/v2/core/bills", {
      issuerAccountNumber: shopNum,
      recipientAccountNumber: aliceNum,
      title: "Auto Invoice",
      amountCents: 12000,
      issue: true,
    });
    expect(bill.status).toBe(201);

    // Alice pays it instantly
    const paid = await v1(
      d1,
      alice,
      "POST",
      `/v1/core/bills/${bill.json.data.billNumber}/pay`,
      { sourceAccountNumber: aliceNum, settlementMode: "instant" },
      "auto-bill-pay-1",
    );
    expect(paid.status).toBe(201);

    // Credential refunds 8000 (within max 10000 & daily 15000)
    const r1 = await v2(
      d1,
      apiKey,
      "POST",
      `/v2/core/transfers/${paid.json.data.transfer.transactionNumber}/refund`,
      { amountCents: 8000, reason: "Automated partial refund" },
      "svc-refund-001",
    );
    expect(r1.status).toBe(201);

    // Fund Joe Shop with enough cash so the next check isolates daily budget enforcement
    await v1(
      d1,
      alice,
      "POST",
      "/v1/core/transfers",
      { sourceAccountNumber: aliceNum, destinationAccountNumber: shopNum, amountCents: 20000, settlementMode: "instant" },
      "fund-shop-for-budget",
    );

    // Outbound transfer exceeding remaining daily budget (7000) is blocked by trigger
    const overBudget = await v2(
      d1,
      apiKey,
      "POST",
      "/v2/core/transfers",
      { sourceAccountNumber: shopNum, destinationAccountNumber: aliceNum, amountCents: 8000 },
      "svc-xfer-over",
    );
    expect(overBudget.status).toBe(403);
    expect(overBudget.json.error?.code).toBe("CREDENTIAL_BUDGET_EXCEEDED");

    // Revoke credential -> immediate 401
    await v1(d1, bob, "POST", `/v1/core/credentials/${cred.json.data.id}/revoke`, {});
    const afterRevoke = await v2(d1, apiKey, "GET", "/v2/core/accounts");
    expect(afterRevoke.status).toBe(401);

    // Verify dynamic config update helper persists P2P refund toggle
    await updateTransactionConfig(d1.env(), "admin-1", { allowP2pRefunds: false });
    const cfg = await getTransactionConfig(d1.env());
    expect(cfg.allowP2pRefunds).toBe(false);
  });

  it("auto-confirms company wires after the configurable delay when enabled", async () => {
    const d1 = new TestD1(true, true);
    await setupAdminAndCompany(d1);
    const alice = await loginAs(d1, "demo-alice");
    const bob = await loginAs(d1, "demo-bob");
    const admin = await loginAs(d1, "admin-1");
    const aliceNum = (await v1(d1, alice, "GET", "/v1/core/accounts")).json.data[0].accountNumber;
    const shopNum = (await v1(d1, bob, "GET", "/v1/core/accounts")).json.data.find((a: any) => a.ownerType === "company").accountNumber;

    // Fund Joe Shop
    await v1(d1, alice, "POST", "/v1/core/transfers", {
      sourceAccountNumber: aliceNum,
      destinationAccountNumber: shopNum,
      amountCents: 30000,
      settlementMode: "instant",
    }, "fund-shop-autoconfirm");

    // Configure company wire auto-confirm delay to 600s and enabled
    const cfgRes = await v1(d1, admin, "PATCH", "/v1/core/config", {
      companyWireAutoConfirmEnabled: true,
      companyWireAutoConfirmSeconds: 600,
    });
    expect(cfgRes.status).toBe(200);
    expect(cfgRes.json.data.companyWireAutoConfirmSeconds).toBe(600);

    // Company initiates outbound wire (no explicit settlementMode) -> pending with ~600s settleAt
    const t0 = Math.floor(Date.now() / 1000);
    const wire = await v1(d1, bob, "POST", "/v1/core/transfers", {
      sourceAccountNumber: shopNum,
      destinationAccountNumber: aliceNum,
      amountCents: 10000,
      memo: "Vendor payout",
    }, "company-wire-auto-1");
    expect(wire.status).toBe(201);
    expect(wire.json.data.status).toBe("pending");
    expect(wire.json.data.settleAt).toBeGreaterThanOrEqual(t0 + 590);
    expect(wire.json.data.settleAt).toBeLessThanOrEqual(t0 + 620);

    // Before 600s, Cron does not confirm it
    await clearDueTransfers(d1.env(), t0 + 300);
    expect((await v1(d1, bob, "GET", `/v1/core/transfers/${wire.json.data.transactionNumber}`)).json.data.status).toBe("pending");

    // If auto-confirm is disabled, Cron skips it even after settleAt
    await v1(d1, admin, "PATCH", "/v1/core/config", { companyWireAutoConfirmEnabled: false });
    await clearDueTransfers(d1.env(), wire.json.data.settleAt + 10);
    expect((await v1(d1, bob, "GET", `/v1/core/transfers/${wire.json.data.transactionNumber}`)).json.data.status).toBe("pending");

    // Re-enabling auto-confirm lets Cron automatically settle it
    await v1(d1, admin, "PATCH", "/v1/core/config", { companyWireAutoConfirmEnabled: true });
    await clearDueTransfers(d1.env(), wire.json.data.settleAt + 10);
    expect((await v1(d1, bob, "GET", `/v1/core/transfers/${wire.json.data.transactionNumber}`)).json.data.status).toBe("settled");
  });
});
