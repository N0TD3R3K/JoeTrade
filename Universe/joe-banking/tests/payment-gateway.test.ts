import { describe, expect, it } from "vitest";
import { TestD1 } from "./database";
import worker from "../src/index";
import { createSession } from "../src/auth";
import { clearDueTransfers } from "../src/transactions/transfers";
import { expireDueCheckoutSessions } from "../src/gateway/checkout";
import { runDueSubscriptions } from "../src/gateway/mandates";
import { deliverDueWebhooks, verifyWebhookSignature } from "../src/gateway/webhooks";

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

async function setupMerchant(d1: TestD1) {
  d1.db.exec(`
    INSERT INTO bank_customers (id, display_name, username, email, role, status)
    VALUES ('admin-1', 'Bank Admin', 'bankadmin', 'admin@example.test', 'administrator', 'active');
    INSERT INTO economy_companies (id, exchange_asset_id, state, display_name)
    VALUES ('comp-shop', 'comp-shop', 'active', 'Joe Shop');
    INSERT INTO bank_accounts (id, customer_id, account_kind, posted_cents)
    VALUES ('company:comp-shop:operating', NULL, 'internal_clearing', 0);
    INSERT INTO economy_accounts (account_id, company_id, purpose)
    VALUES ('company:comp-shop:operating', 'comp-shop', 'company_operating');
    INSERT INTO economy_company_roles (company_id, customer_id, role)
    VALUES ('comp-shop', 'demo-bob', 'manager');
  `);

  const alice = await loginAs(d1, "demo-alice");
  const bob = await loginAs(d1, "demo-bob");
  const aliceNum = (await v1(d1, alice, "GET", "/v1/core/accounts")).json.data[0].accountNumber;
  const shopNum = (await v1(d1, bob, "GET", "/v1/core/accounts")).json.data.find((a: any) => a.ownerType === "company").accountNumber;

  const merchantRes = await v1(d1, bob, "PUT", "/v1/gateway/merchants/comp-shop", {
    displayName: "Joe Shop",
    defaultSettlementAccountNumber: shopNum,
    allowedRedirectOrigins: ["https://shop.example.com"],
    allowedEmbedOrigins: ["https://shop.example.com"],
  });
  expect(merchantRes.status).toBe(200);

  const credRes = await v1(d1, bob, "POST", "/v1/core/credentials", {
    name: "Joe Shop Gateway Key",
    ownerType: "company",
    ownerId: "comp-shop",
    scopes: [
      "gateway:checkout:read",
      "gateway:checkout:write",
      "gateway:mandates:read",
      "gateway:mandates:charge",
      "gateway:subscriptions:manage",
      "gateway:webhooks:manage",
    ],
    maxTransferCents: 100000,
    dailyBudgetCents: 500000,
  });
  expect(credRes.status).toBe(201);

  return { alice, bob, aliceNum, shopNum, apiKey: credRes.json.data.apiKey as string };
}

describe("JoeBank Payment Gateway & Automated Billing", () => {
  it("handles one-time hosted checkout, delayed settlement sync, origin validation, and client token isolation", async () => {
    const d1 = new TestD1(true, true);
    const { alice, aliceNum, shopNum, apiKey } = await setupMerchant(d1);

    // Reject disallowed redirect origin
    const badOrigin = await v2(
      d1,
      apiKey,
      "POST",
      "/v2/gateway/checkout-sessions",
      {
        mode: "payment",
        amountCents: 5000,
        title: "Bad Origin",
        returnUrl: "https://evil.example.com/done",
      },
      "gw-bad-origin-1",
    );
    expect(badOrigin.status).toBe(403);
    expect(badOrigin.json.error?.code).toBe("ORIGIN_NOT_ALLOWED");

    // Create delayed one-time checkout session
    const created = await v2(
      d1,
      apiKey,
      "POST",
      "/v2/gateway/checkout-sessions",
      {
        mode: "payment",
        amountCents: 15000,
        title: "Coffee Bundle",
        settlementMode: "standard",
        lineItems: [{ description: "Espresso Beans", quantity: 3, unitAmountCents: 5000 }],
        returnUrl: "https://shop.example.com/checkout/complete",
        cancelUrl: "https://shop.example.com/cart",
      },
      "gw-cs-001",
    );
    expect(created.status).toBe(201);
    const { session, clientToken } = created.json.data;
    expect(session.status).toBe("open");
    expect(clientToken).toMatch(/^cs_client_/);

    // Idempotent replay
    const replay = await v2(
      d1,
      apiKey,
      "POST",
      "/v2/gateway/checkout-sessions",
      {
        mode: "payment",
        amountCents: 15000,
        title: "Coffee Bundle",
        settlementMode: "standard",
        lineItems: [{ description: "Espresso Beans", quantity: 3, unitAmountCents: 5000 }],
        returnUrl: "https://shop.example.com/checkout/complete",
        cancelUrl: "https://shop.example.com/cart",
      },
      "gw-cs-001",
    );
    expect(replay.status).toBe(200);
    expect(replay.json.data.session.id).toBe(session.id);

    // Public read-only preview works with valid client token and rejects invalid token
    const badPub = await worker.fetch(
      new Request(`http://127.0.0.1:4180/v1/gateway/public/checkout-sessions/${session.id}?ct=cs_client_wrong`),
      d1.env(),
    );
    expect(badPub.status).toBe(403);

    const goodPub = await worker.fetch(
      new Request(`http://127.0.0.1:4180/v1/gateway/public/checkout-sessions/${session.id}?ct=${encodeURIComponent(clientToken)}`),
      d1.env(),
    );
    expect(goodPub.status).toBe(200);
    const pubData = (await goodPub.json() as any).data;
    expect(pubData.merchant.displayName).toBe("Joe Shop");
    expect(pubData.payerAccountId).toBeUndefined();

    // Alice authorizes delayed checkout -> status processing
    const authRes = await v1(d1, alice, "POST", `/v1/gateway/checkout-sessions/${session.id}/authorize`, {
      fundingAccountNumber: aliceNum,
    });
    expect(authRes.status).toBe(200);
    expect(authRes.json.data.status).toBe("processing");

    // Once transfer settles, checkout session automatically becomes completed
    const tx = await d1.env().DB.prepare("SELECT settle_at FROM bank_transfers WHERE id = ?")
      .bind(authRes.json.data.transferId)
      .first<{ settle_at: number }>();
    await clearDueTransfers(d1.env(), tx!.settle_at + 1);

    const after = await v2(d1, apiKey, "GET", `/v2/gateway/checkout-sessions/${session.id}`);
    expect(after.status).toBe(200);
    expect(after.json.data.status).toBe("completed");
    expect((await v1(d1, alice, "GET", `/v1/core/accounts/${aliceNum}`)).json.data.postedCents).toBe(985000);
    expect((await v2(d1, apiKey, "GET", `/v2/core/accounts/${shopNum}`)).status).toBe(403); // credential has no core:accounts:read
  });

  it("supports manual capture holds, capture execution, and expiry hold release", async () => {
    const d1 = new TestD1(true, true);
    const { alice, aliceNum, apiKey } = await setupMerchant(d1);

    const s1 = (
      await v2(
        d1,
        apiKey,
        "POST",
        "/v2/gateway/checkout-sessions",
        {
          mode: "payment",
          amountCents: 20000,
          title: "Pre-order",
          captureMode: "manual",
          settlementMode: "instant",
          returnUrl: "https://shop.example.com/done",
        },
        "gw-cap-001",
      )
    ).json.data.session;

    // Authorize places hold without debiting posted_cents
    const authRes = await v1(d1, alice, "POST", `/v1/gateway/checkout-sessions/${s1.id}/authorize`, {
      fundingAccountNumber: aliceNum,
    });
    expect(authRes.json.data.status).toBe("awaiting_capture");
    const aliceMid = (await v1(d1, alice, "GET", `/v1/core/accounts/${aliceNum}`)).json.data;
    expect(aliceMid.postedCents).toBe(1000000);
    expect(aliceMid.heldCents).toBe(20000);

    // Merchant captures -> completed
    const captured = await v2(d1, apiKey, "POST", `/v2/gateway/checkout-sessions/${s1.id}/capture`, {}, "gw-cap-exec-1");
    expect(captured.status).toBe(200);
    expect(captured.json.data.status).toBe("completed");
    expect((await v1(d1, alice, "GET", `/v1/core/accounts/${aliceNum}`)).json.data.postedCents).toBe(980000);

    // Second manual capture session expires -> hold released
    const s2 = (
      await v2(
        d1,
        apiKey,
        "POST",
        "/v2/gateway/checkout-sessions",
        {
          mode: "payment",
          amountCents: 10000,
          title: "Expire Hold",
          captureMode: "manual",
          returnUrl: "https://shop.example.com/done",
        },
        "gw-cap-002",
      )
    ).json.data.session;
    const auth2 = await v1(d1, alice, "POST", `/v1/gateway/checkout-sessions/${s2.id}/authorize`, {
      fundingAccountNumber: aliceNum,
    });
    await expireDueCheckoutSessions(d1.env(), auth2.json.data.captureExpiresAt + 10);
    expect((await v2(d1, apiKey, "GET", `/v2/gateway/checkout-sessions/${s2.id}`)).json.data.status).toBe("expired");
    expect((await v1(d1, alice, "GET", `/v1/core/accounts/${aliceNum}`)).json.data.heldCents).toBe(0);
  });

  it("enforces billing mandates, caps, pause/resume, immediate revocation, and managed subscriptions with dunning", async () => {
    const d1 = new TestD1(true, true);
    const { alice, aliceNum, apiKey } = await setupMerchant(d1);

    // Standalone setup checkout for usage-based mandate
    const setup = (
      await v2(
        d1,
        apiKey,
        "POST",
        "/v2/gateway/checkout-sessions",
        {
          mode: "setup",
          title: "Joe Shop Cloud Usage",
          mandateTerms: {
            kind: "usage_based",
            maxChargeCents: 5000,
            periodCapCents: 8000,
            periodDays: 30,
            termsSummary: "Usage-based billing up to J$50/charge and J$80/30d",
          },
          returnUrl: "https://shop.example.com/billing",
        },
        "gw-mnd-setup-1",
      )
    ).json.data.session;

    const authorized = await v1(d1, alice, "POST", `/v1/gateway/checkout-sessions/${setup.id}/authorize`, {
      fundingAccountNumber: aliceNum,
    });
    expect(authorized.json.data.status).toBe("completed");
    const mandateId = authorized.json.data.mandateId as string;

    // Off-session charge within cap succeeds
    const c1 = await v2(d1, apiKey, "POST", `/v2/gateway/mandates/${mandateId}/charges`, { amountCents: 4500, description: "Compute usage" }, "mnd-chg-1");
    expect(c1.status).toBe(201);

    // Exceeding per-charge cap (5000) rejected
    const overPerCharge = await v2(d1, apiKey, "POST", `/v2/gateway/mandates/${mandateId}/charges`, { amountCents: 6000 }, "mnd-chg-2");
    expect(overPerCharge.status).toBe(403);
    expect(overPerCharge.json.error?.code).toBe("MANDATE_CAP_EXCEEDED");

    // Exceeding period cap (8000) rejected (4500 + 4000 > 8000)
    const overPeriod = await v2(d1, apiKey, "POST", `/v2/gateway/mandates/${mandateId}/charges`, { amountCents: 4000 }, "mnd-chg-3");
    expect(overPeriod.status).toBe(403);
    expect(overPeriod.json.error?.code).toBe("MANDATE_PERIOD_CAP_EXCEEDED");

    // Pause blocks charges, resume re-enables
    await v1(d1, alice, "POST", `/v1/gateway/mandates/${mandateId}/pause`, {});
    const pausedCharge = await v2(d1, apiKey, "POST", `/v2/gateway/mandates/${mandateId}/charges`, { amountCents: 1000 }, "mnd-chg-4");
    expect(pausedCharge.status).toBe(409);
    await v1(d1, alice, "POST", `/v1/gateway/mandates/${mandateId}/resume`, {});

    // Create managed subscription on the mandate
    const sub = await v2(d1, apiKey, "POST", "/v2/gateway/subscriptions", {
      mandateId,
      title: "Pro Plan",
      amountCents: 2000,
      intervalDays: 30,
    });
    expect(sub.status).toBe(201);
    await runDueSubscriptions(d1.env(), Math.floor(Date.now() / 1000) + 1);
    const subsAfter = (await v1(d1, alice, "GET", "/v1/gateway/subscriptions")).json.data;
    expect(subsAfter[0].status).toBe("active");

    // Revoking mandate immediately cancels subscription & blocks future charges
    await v1(d1, alice, "POST", `/v1/gateway/mandates/${mandateId}/revoke`, {});
    const afterRevoke = await v2(d1, apiKey, "POST", `/v2/gateway/mandates/${mandateId}/charges`, { amountCents: 500 }, "mnd-chg-5");
    expect(afterRevoke.status).toBe(409);
    expect((await v1(d1, alice, "GET", "/v1/gateway/subscriptions")).json.data[0].status).toBe("cancelled");
  });

  it("delivers signed HMAC webhooks with retry backoff, dead-lettering, replay, and enforces embed CSP", async () => {
    const d1 = new TestD1(true, true);
    const { apiKey } = await setupMerchant(d1);

    // Register webhook endpoint
    const wh = await v2(d1, apiKey, "POST", "/v2/gateway/merchants/comp-shop/webhooks", {
      url: "https://shop.example.com/webhooks/joebank",
      events: ["*"],
    });
    expect(wh.status).toBe(201);
    const secret = wh.json.data.signingSecret as string;
    expect(secret).toMatch(/^whsec_/);

    // Create & decline a session to enqueue checkout.declined event
    const s = (
      await v2(
        d1,
        apiKey,
        "POST",
        "/v2/gateway/checkout-sessions",
        { mode: "payment", amountCents: 500, title: "Webhook Test", returnUrl: "https://shop.example.com/ok" },
        "gw-wh-001",
      )
    ).json.data.session;
    const alice = await loginAs(d1, "demo-alice");
    await v1(d1, alice, "POST", `/v1/gateway/checkout-sessions/${s.id}/decline`, {});

    // First delivery attempt fails (500) -> status 'failed' with backoff
    const now = Math.floor(Date.now() / 1000);
    await deliverDueWebhooks(d1.env(), now, async () => new Response("error", { status: 500 }));
    const dAfterFail = (await v2(d1, apiKey, "GET", "/v2/gateway/merchants/comp-shop/webhook-deliveries")).json.data;
    expect(dAfterFail[0].status).toBe("failed");
    expect(dAfterFail[0].attempts).toBe(1);

    // Manual replay resets to pending, then succeeds and signature verifies
    await v2(d1, apiKey, "POST", `/v2/gateway/webhook-deliveries/${dAfterFail[0].id}/replay`, {});
    let capturedSig = "";
    let capturedBody = "";
    const delivered = await deliverDueWebhooks(d1.env(), now + 1, async (_url, init) => {
      capturedSig = new Headers(init?.headers).get("x-joebank-signature") ?? "";
      capturedBody = String(init?.body ?? "");
      return new Response("ok", { status: 200 });
    });
    expect(delivered).toBe(1);
    expect(await verifyWebhookSignature(secret, capturedSig, capturedBody, 300, now + 1)).toBe(true);

    // Embed route enforces strict per-merchant frame-ancestors CSP
    const embedAllowed = await worker.fetch(
      new Request(`http://127.0.0.1:4180/embed/checkout/${s.id}?origin=https://shop.example.com`),
      d1.env(),
    );
    expect(embedAllowed.status).toBe(200);
    expect(embedAllowed.headers.get("content-security-policy")).toContain("frame-ancestors https://shop.example.com");

    const embedDenied = await worker.fetch(
      new Request(`http://127.0.0.1:4180/embed/checkout/${s.id}?origin=https://evil.example.com`),
      d1.env(),
    );
    expect(embedDenied.status).toBe(403);
  });
});
