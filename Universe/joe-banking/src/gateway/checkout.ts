import type { Customer, Env } from "../env";
import { ApiError, amountField, sha256, textField } from "../http";
import { seconds } from "../../../shared/economy/runtime";
import { dueItems, attemptJob } from "../economy/jobs";
import { getAccountById, getAccountByNumber } from "../transactions/accounts";
import { createTransfer } from "../transactions/transfers";
import { requireOwnerAccess, requireScope, sessionAuthContext, type CoreAuthContext } from "../transactions/service-auth";
import { getGatewayConfig, nextGatewayNumber } from "./config";
import { assertAllowedOriginUrl, getMerchantRow, isLocalEnv } from "./merchants";
import { enqueueGatewayEvent } from "./webhooks";

export interface CheckoutSessionRow {
  id: string;
  company_id: string;
  destination_account_id: string;
  mode: "payment" | "setup" | "payment_with_mandate";
  client_token_hash: string;
  idempotency_key: string;
  request_hash: string;
  amount_cents: number | null;
  currency: string;
  title: string;
  description: string;
  line_items_json: string;
  metadata_json: string;
  capture_mode: "automatic" | "manual";
  settlement_mode: "standard" | "instant";
  mandate_terms_json: string | null;
  return_url: string;
  cancel_url: string;
  payer_customer_id: string | null;
  payer_account_id: string | null;
  capture_hold_id: string | null;
  capture_expires_at: number | null;
  transfer_id: string | null;
  mandate_id: string | null;
  status: string;
  expires_at: number;
  authorized_at: number | null;
  completed_at: number | null;
  created_at: number;
}

function randomToken(bytes = 24): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function formatCheckoutSession(r: CheckoutSessionRow, includePrivate = true) {
  return {
    id: r.id,
    companyId: r.company_id,
    mode: r.mode,
    amountCents: r.amount_cents,
    currency: r.currency,
    title: r.title,
    description: r.description,
    lineItems: JSON.parse(r.line_items_json),
    metadata: includePrivate ? JSON.parse(r.metadata_json) : undefined,
    captureMode: r.capture_mode,
    settlementMode: r.settlement_mode,
    mandateTerms: r.mandate_terms_json ? JSON.parse(r.mandate_terms_json) : null,
    returnUrl: r.return_url,
    cancelUrl: r.cancel_url,
    status: r.status,
    expiresAt: r.expires_at,
    authorizedAt: r.authorized_at,
    completedAt: r.completed_at,
    createdAt: r.created_at,
    ...(includePrivate
      ? {
          payerCustomerId: r.payer_customer_id,
          payerAccountId: r.payer_account_id,
          captureHoldId: r.capture_hold_id,
          captureExpiresAt: r.capture_expires_at,
          transferId: r.transfer_id,
          mandateId: r.mandate_id,
        }
      : {}),
  };
}

export async function createCheckoutSession(
  e: Env,
  auth: CoreAuthContext,
  input: Record<string, unknown>,
  idempotencyKey: string,
  now = seconds(),
) {
  requireScope(auth, "gateway:checkout:write");
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey)) {
    throw new ApiError(400, "IDEMPOTENCY_REQUIRED", "Provide a valid Idempotency-Key.");
  }
  const companyId = input.companyId
    ? textField(input.companyId, "companyId", 128)
    : auth.ownerScope?.ownerType === "company"
      ? auth.ownerScope.ownerId
      : (() => {
          throw new ApiError(400, "INVALID_FIELD", "companyId is required.");
        })();
  await requireOwnerAccess(e, auth, "company", companyId);

  const merchant = await getMerchantRow(e, companyId);
  if (!merchant || merchant.status !== "active") {
    throw new ApiError(409, "MERCHANT_NOT_ACTIVE", "Configure an active gateway merchant profile first.");
  }

  const reqHash = await sha256(JSON.stringify(input));
  const existing = await e.DB.prepare(
    "SELECT * FROM gateway_checkout_sessions WHERE company_id = ? AND idempotency_key = ?",
  )
    .bind(companyId, idempotencyKey)
    .first<CheckoutSessionRow>();
  if (existing) {
    if (existing.request_hash !== reqHash) {
      throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Idempotency-Key was already used with different session parameters.");
    }
    return {
      session: formatCheckoutSession(existing),
      checkoutUrl: `${e.APP_ORIGIN}/checkout/${existing.id}`,
      embedUrl: `${e.APP_ORIGIN}/embed/checkout/${existing.id}`,
      replayed: true,
    };
  }

  const config = await getGatewayConfig(e);
  const mode = input.mode === "setup" || input.mode === "payment_with_mandate" ? input.mode : "payment";
  const amountCents = mode === "setup" ? null : amountField(input.amountCents);
  const title = textField(input.title, "title", 180);
  const description = textField(input.description ?? "", "description", 1000, false);
  const lineItems = Array.isArray(input.lineItems) ? input.lineItems.slice(0, 50) : [];
  const metadata = input.metadata && typeof input.metadata === "object" && !Array.isArray(input.metadata) ? input.metadata : {};

  const captureMode = input.captureMode === "manual" ? "manual" : "automatic";
  if (captureMode === "manual" && !config.allowManualCapture) {
    throw new ApiError(403, "MANUAL_CAPTURE_DISABLED", "Manual capture is disabled by bank policy.");
  }
  const settlementMode = input.settlementMode === "instant" ? "instant" : "standard";

  let mandateTerms: Record<string, unknown> | null = null;
  if (mode !== "payment") {
    const raw = (input.mandateTerms ?? {}) as Record<string, unknown>;
    const kind = raw.kind === "usage_based" ? "usage_based" : "fixed_recurring";
    if (kind === "usage_based" && !config.allowUsageMandates) {
      throw new ApiError(403, "USAGE_MANDATES_DISABLED", "Usage-based mandates are disabled by bank policy.");
    }
    const maxChargeCents = amountField(raw.maxChargeCents ?? amountCents ?? 0);
    mandateTerms = {
      kind,
      fixedAmountCents: kind === "fixed_recurring" ? amountField(raw.fixedAmountCents ?? maxChargeCents) : null,
      intervalDays: kind === "fixed_recurring" ? (typeof raw.intervalDays === "number" ? raw.intervalDays : 30) : null,
      maxChargeCents,
      periodCapCents: typeof raw.periodCapCents === "number" ? raw.periodCapCents : null,
      periodDays: typeof raw.periodDays === "number" ? raw.periodDays : 30,
      termsSummary: textField(raw.termsSummary ?? `${title} recurring billing authorization`, "termsSummary", 500),
      expiresAt: typeof raw.expiresAt === "number" ? raw.expiresAt : null,
    };
  }

  const allowedRedirects = JSON.parse(merchant.allowed_redirect_origins_json) as string[];
  const local = isLocalEnv(e);
  const returnUrl = assertAllowedOriginUrl(textField(input.returnUrl, "returnUrl", 500), allowedRedirects, local);
  const cancelUrl = assertAllowedOriginUrl(textField(input.cancelUrl ?? input.returnUrl, "cancelUrl", 500), allowedRedirects, local);

  let destAccountId = merchant.default_settlement_account_id;
  if (input.destinationAccountNumber) {
    const acct = await getAccountByNumber(e, textField(input.destinationAccountNumber, "destinationAccountNumber", 32));
    if (!acct || acct.owner_type !== "company" || acct.owner_id !== companyId || acct.status === "closed") {
      throw new ApiError(400, "INVALID_ACCOUNT", "Destination account must be an open account owned by this merchant.");
    }
    destAccountId = acct.account_id;
  }

  const ttlRaw = typeof input.ttlSeconds === "number" ? input.ttlSeconds : config.defaultSessionTtlSeconds;
  const ttl = Math.min(Math.max(ttlRaw, config.minSessionTtlSeconds), config.maxSessionTtlSeconds);
  const expiresAt = now + ttl;

  const id = `cs_${crypto.randomUUID().replaceAll("-", "")}`;
  const clientToken = `cs_client_${randomToken(24)}`;
  const clientTokenHash = await sha256(clientToken);

  await e.DB.prepare(
    `INSERT INTO gateway_checkout_sessions
      (id, company_id, destination_account_id, mode, client_token_hash, idempotency_key, request_hash, amount_cents, title, description, line_items_json, metadata_json, capture_mode, settlement_mode, mandate_terms_json, return_url, cancel_url, status, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
  )
    .bind(
      id,
      companyId,
      destAccountId,
      mode,
      clientTokenHash,
      idempotencyKey,
      reqHash,
      amountCents,
      title,
      description,
      JSON.stringify(lineItems),
      JSON.stringify(metadata),
      captureMode,
      settlementMode,
      mandateTerms ? JSON.stringify(mandateTerms) : null,
      returnUrl,
      cancelUrl,
      expiresAt,
      now,
    )
    .run();

  const created = await e.DB.prepare("SELECT * FROM gateway_checkout_sessions WHERE id = ?")
    .bind(id)
    .first<CheckoutSessionRow>();

  return {
    session: formatCheckoutSession(created!),
    clientToken,
    checkoutUrl: `${e.APP_ORIGIN}/checkout/${id}?ct=${encodeURIComponent(clientToken)}`,
    embedUrl: `${e.APP_ORIGIN}/embed/checkout/${id}?ct=${encodeURIComponent(clientToken)}`,
    replayed: false,
  };
}

export async function getCheckoutSessionPublic(e: Env, sessionId: string, clientToken?: string | null, now = seconds()) {
  const row = await e.DB.prepare("SELECT * FROM gateway_checkout_sessions WHERE id = ?")
    .bind(sessionId)
    .first<CheckoutSessionRow>();
  if (!row) throw new ApiError(404, "SESSION_NOT_FOUND", "Checkout session not found.");
  if (clientToken) {
    if ((await sha256(clientToken)) !== row.client_token_hash) {
      throw new ApiError(403, "INVALID_CLIENT_TOKEN", "Invalid checkout client token.");
    }
  }
  if (row.status === "open" && row.expires_at <= now) {
    await e.DB.prepare("UPDATE gateway_checkout_sessions SET status = 'expired' WHERE id = ? AND status = 'open'")
      .bind(row.id)
      .run();
    row.status = "expired";
  }
  const merchant = await getMerchantRow(e, row.company_id);
  return {
    ...formatCheckoutSession(row, false),
    merchant: {
      companyId: row.company_id,
      displayName: merchant?.display_name ?? row.company_id,
      supportUrl: merchant?.support_url ?? "",
      allowedEmbedOrigins: merchant ? JSON.parse(merchant.allowed_embed_origins_json) : [],
    },
  };
}

export async function getCheckoutSessionForMerchant(e: Env, auth: CoreAuthContext, sessionId: string) {
  requireScope(auth, "gateway:checkout:read");
  const row = await e.DB.prepare("SELECT * FROM gateway_checkout_sessions WHERE id = ?")
    .bind(sessionId)
    .first<CheckoutSessionRow>();
  if (!row) throw new ApiError(404, "SESSION_NOT_FOUND", "Checkout session not found.");
  await requireOwnerAccess(e, auth, "company", row.company_id);
  return formatCheckoutSession(row);
}

export async function listCheckoutSessions(e: Env, auth: CoreAuthContext, companyId: string, limit = 50) {
  requireScope(auth, "gateway:checkout:read");
  await requireOwnerAccess(e, auth, "company", companyId);
  const rows = await e.DB.prepare(
    "SELECT * FROM gateway_checkout_sessions WHERE company_id = ? ORDER BY created_at DESC LIMIT ?",
  )
    .bind(companyId, Math.min(Math.max(limit, 1), 100))
    .all<CheckoutSessionRow>();
  return rows.results.map((r) => formatCheckoutSession(r));
}

async function createMandateRecord(
  e: Env,
  session: CheckoutSessionRow,
  customerId: string,
  fundingAccountId: string,
  now: number,
): Promise<string> {
  const terms = JSON.parse(session.mandate_terms_json!) as Record<string, unknown>;
  const mandateId = `mnd_${crypto.randomUUID().replaceAll("-", "")}`;
  const mandateNumber = await nextGatewayNumber(e, "JBM");
  const termsHash = await sha256(JSON.stringify({ sessionId: session.id, customerId, fundingAccountId, terms }));
  await e.DB.prepare(
    `INSERT INTO gateway_mandates
      (id, mandate_number, company_id, destination_account_id, customer_id, funding_account_id, kind, fixed_amount_cents, interval_days, max_charge_cents, period_cap_cents, period_days, terms_summary, terms_hash, checkout_session_id, status, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
  )
    .bind(
      mandateId,
      mandateNumber,
      session.company_id,
      session.destination_account_id,
      customerId,
      fundingAccountId,
      String(terms.kind),
      typeof terms.fixedAmountCents === "number" ? terms.fixedAmountCents : null,
      typeof terms.intervalDays === "number" ? terms.intervalDays : null,
      Number(terms.maxChargeCents),
      typeof terms.periodCapCents === "number" ? terms.periodCapCents : null,
      typeof terms.periodDays === "number" ? terms.periodDays : 30,
      String(terms.termsSummary ?? session.title),
      termsHash,
      session.id,
      typeof terms.expiresAt === "number" ? terms.expiresAt : null,
      now,
    )
    .run();
  await enqueueGatewayEvent(
    e,
    session.company_id,
    mandateId,
    "mandate.created",
    { mandateId, mandateNumber, customerId, kind: terms.kind, maxChargeCents: terms.maxChargeCents, checkoutSessionId: session.id },
    now,
  );
  return mandateId;
}

export async function authorizeCheckoutSession(
  e: Env,
  customer: Customer,
  sessionId: string,
  fundingAccountNumber: string,
  now = seconds(),
) {
  const session = await e.DB.prepare("SELECT * FROM gateway_checkout_sessions WHERE id = ?")
    .bind(sessionId)
    .first<CheckoutSessionRow>();
  if (!session) throw new ApiError(404, "SESSION_NOT_FOUND", "Checkout session not found.");
  if (session.status !== "open" || session.expires_at <= now) {
    if (session.status === "open") {
      await e.DB.prepare("UPDATE gateway_checkout_sessions SET status = 'expired' WHERE id = ? AND status = 'open'").bind(session.id).run();
    }
    throw new ApiError(409, "SESSION_EXPIRED", "This checkout session is no longer open.");
  }

  const funding = await getAccountByNumber(e, fundingAccountNumber);
  if (!funding || funding.owner_type !== "member" || funding.owner_id !== customer.id || funding.status !== "active") {
    throw new ApiError(403, "INVALID_ACCOUNT", "Select one of your active personal accounts.");
  }
  const dest = await getAccountById(e, session.destination_account_id);
  if (!dest || dest.status === "closed") {
    throw new ApiError(409, "MERCHANT_ACCOUNT_UNAVAILABLE", "Merchant settlement account is unavailable.");
  }

  const config = await getGatewayConfig(e);

  // Mode 1: Standalone mandate setup (no payment)
  if (session.mode === "setup") {
    const mandateId = await createMandateRecord(e, session, customer.id, funding.account_id, now);
    await e.DB.prepare(
      "UPDATE gateway_checkout_sessions SET status = 'completed', payer_customer_id = ?, payer_account_id = ?, mandate_id = ?, authorized_at = ?, completed_at = ? WHERE id = ?",
    )
      .bind(customer.id, funding.account_id, mandateId, now, now, session.id)
      .run();
    await enqueueGatewayEvent(
      e,
      session.company_id,
      session.id,
      "checkout.completed",
      { sessionId: session.id, mode: session.mode, mandateId, status: "completed" },
      now,
    );
    return formatCheckoutSession((await e.DB.prepare("SELECT * FROM gateway_checkout_sessions WHERE id = ?").bind(session.id).first<CheckoutSessionRow>())!);
  }

  // Mode 2: Manual capture (place authorization hold only)
  if (session.capture_mode === "manual") {
    const holdId = `hold_${crypto.randomUUID().replaceAll("-", "")}`;
    const captureExpiresAt = now + config.manualCaptureMaxSeconds;
    try {
      await e.DB.batch([
        e.DB.prepare(
          "INSERT INTO transfer_holds (id, account_id, transfer_id, amount_cents, status, created_at) VALUES (?, ?, ?, ?, 'active', ?)",
        ).bind(holdId, funding.account_id, `cap:${session.id}`, session.amount_cents!, now),
        e.DB.prepare(
          "UPDATE gateway_checkout_sessions SET status = 'awaiting_capture', payer_customer_id = ?, payer_account_id = ?, capture_hold_id = ?, capture_expires_at = ?, authorized_at = ? WHERE id = ? AND status = 'open' AND expires_at > ?",
        ).bind(customer.id, funding.account_id, holdId, captureExpiresAt, now, session.id, now),
      ]);
    } catch (err) {
      if (String(err).includes("INSUFFICIENT_FUNDS")) {
        throw new ApiError(409, "INSUFFICIENT_FUNDS", "Available balance does not cover this authorization.");
      }
      throw err;
    }
    const mandateId = session.mode === "payment_with_mandate"
      ? await createMandateRecord(e, session, customer.id, funding.account_id, now)
      : null;
    if (mandateId) {
      await e.DB.prepare("UPDATE gateway_checkout_sessions SET mandate_id = ? WHERE id = ?").bind(mandateId, session.id).run();
    }
    await enqueueGatewayEvent(
      e,
      session.company_id,
      session.id,
      "checkout.authorized",
      { sessionId: session.id, amountCents: session.amount_cents, captureMode: "manual", captureExpiresAt, mandateId },
      now,
    );
    return formatCheckoutSession((await e.DB.prepare("SELECT * FROM gateway_checkout_sessions WHERE id = ?").bind(session.id).first<CheckoutSessionRow>())!);
  }

  // Mode 3: Automatic capture (delegate to transaction core)
  const payerAuth = sessionAuthContext(customer);
  const { transfer } = await createTransfer(
    e,
    payerAuth,
    {
      sourceAccountNumber: funding.account_number,
      destinationAccountNumber: dest.account_number,
      amountCents: session.amount_cents!,
      category: "payment",
      memo: session.title,
      externalReference: session.id,
      metadata: { checkoutSessionId: session.id, companyId: session.company_id },
      settlementMode: session.settlement_mode,
    },
    `cs_pay_${session.id}`,
    now,
  );

  const mandateId = session.mode === "payment_with_mandate"
    ? await createMandateRecord(e, session, customer.id, funding.account_id, now)
    : null;
  const nextStatus = transfer.status === "settled" ? "completed" : "processing";

  await e.DB.prepare(
    "UPDATE gateway_checkout_sessions SET status = ?, payer_customer_id = ?, payer_account_id = ?, transfer_id = ?, mandate_id = ?, authorized_at = ?, completed_at = ? WHERE id = ?",
  )
    .bind(nextStatus, customer.id, funding.account_id, transfer.id, mandateId, now, nextStatus === "completed" ? now : null, session.id)
    .run();

  await enqueueGatewayEvent(
    e,
    session.company_id,
    session.id,
    nextStatus === "completed" ? "checkout.completed" : "checkout.authorized",
    {
      sessionId: session.id,
      status: nextStatus,
      amountCents: session.amount_cents,
      transactionNumber: transfer.transactionNumber,
      transferId: transfer.id,
      mandateId,
    },
    now,
  );

  return formatCheckoutSession((await e.DB.prepare("SELECT * FROM gateway_checkout_sessions WHERE id = ?").bind(session.id).first<CheckoutSessionRow>())!);
}

export async function declineCheckoutSession(e: Env, sessionId: string, now = seconds()) {
  const session = await e.DB.prepare("SELECT * FROM gateway_checkout_sessions WHERE id = ?")
    .bind(sessionId)
    .first<CheckoutSessionRow>();
  if (!session) throw new ApiError(404, "SESSION_NOT_FOUND", "Checkout session not found.");
  if (session.status !== "open") {
    throw new ApiError(409, "INVALID_STATE", `Session cannot be declined from status ${session.status}.`);
  }
  await e.DB.prepare("UPDATE gateway_checkout_sessions SET status = 'declined' WHERE id = ? AND status = 'open'").bind(session.id).run();
  await enqueueGatewayEvent(e, session.company_id, session.id, "checkout.declined", { sessionId: session.id }, now);
  return formatCheckoutSession((await e.DB.prepare("SELECT * FROM gateway_checkout_sessions WHERE id = ?").bind(session.id).first<CheckoutSessionRow>())!);
}

export async function captureCheckoutSession(
  e: Env,
  auth: CoreAuthContext,
  sessionId: string,
  idempotencyKey: string,
  now = seconds(),
) {
  requireScope(auth, "gateway:checkout:write");
  const session = await e.DB.prepare("SELECT * FROM gateway_checkout_sessions WHERE id = ?")
    .bind(sessionId)
    .first<CheckoutSessionRow>();
  if (!session) throw new ApiError(404, "SESSION_NOT_FOUND", "Checkout session not found.");
  await requireOwnerAccess(e, auth, "company", session.company_id);
  if (session.status !== "awaiting_capture") {
    throw new ApiError(409, "INVALID_STATE", `Session cannot be captured from status ${session.status}.`);
  }
  if (!session.payer_account_id || !session.capture_hold_id) {
    throw new ApiError(409, "INVALID_CAPTURE", "Session has no authorization hold to capture.");
  }

  // Release authorization hold right before creating the transfer so funds are not double-held
  await e.DB.prepare("UPDATE transfer_holds SET status = 'released', resolved_at = ? WHERE id = ? AND status = 'active'")
    .bind(now, session.capture_hold_id)
    .run();

  const payerAcct = (await getAccountById(e, session.payer_account_id))!;
  const destAcct = (await getAccountById(e, session.destination_account_id))!;
  const captureAuth: CoreAuthContext = {
    principalType: "service_credential",
    initiatorType: "system",
    initiatorId: `capture:${session.id}`,
    actorCustomerId: null,
    isAdmin: false,
    ownerScope: { ownerType: "member", ownerId: payerAcct.owner_id },
    allowedAccountIds: [payerAcct.account_id],
    scopes: new Set(["core:transfers:write"]),
    credentialId: null,
    maxTransferCents: null,
    dailyBudgetCents: null,
  };

  const { transfer } = await createTransfer(
    e,
    captureAuth,
    {
      sourceAccountNumber: payerAcct.account_number,
      destinationAccountNumber: destAcct.account_number,
      amountCents: session.amount_cents!,
      category: "payment",
      memo: `Capture: ${session.title}`,
      externalReference: session.id,
      metadata: { checkoutSessionId: session.id, capturedBy: auth.initiatorId },
      settlementMode: session.settlement_mode,
    },
    idempotencyKey,
    now,
  );

  const nextStatus = transfer.status === "settled" ? "completed" : "processing";
  await e.DB.prepare(
    "UPDATE gateway_checkout_sessions SET status = ?, transfer_id = ?, completed_at = ? WHERE id = ?",
  )
    .bind(nextStatus, transfer.id, nextStatus === "completed" ? now : null, session.id)
    .run();

  await enqueueGatewayEvent(
    e,
    session.company_id,
    session.id,
    nextStatus === "completed" ? "checkout.completed" : "checkout.captured",
    { sessionId: session.id, transferId: transfer.id, transactionNumber: transfer.transactionNumber, status: nextStatus },
    now,
  );

  return formatCheckoutSession((await e.DB.prepare("SELECT * FROM gateway_checkout_sessions WHERE id = ?").bind(session.id).first<CheckoutSessionRow>())!);
}

export async function cancelCheckoutSession(e: Env, auth: CoreAuthContext, sessionId: string, now = seconds()) {
  requireScope(auth, "gateway:checkout:write");
  const session = await e.DB.prepare("SELECT * FROM gateway_checkout_sessions WHERE id = ?")
    .bind(sessionId)
    .first<CheckoutSessionRow>();
  if (!session) throw new ApiError(404, "SESSION_NOT_FOUND", "Checkout session not found.");
  await requireOwnerAccess(e, auth, "company", session.company_id);
  if (session.status !== "open" && session.status !== "awaiting_capture") {
    throw new ApiError(409, "INVALID_STATE", `Session cannot be cancelled from status ${session.status}.`);
  }
  const stmts: D1PreparedStatement[] = [
    e.DB.prepare("UPDATE gateway_checkout_sessions SET status = 'cancelled' WHERE id = ?").bind(session.id),
  ];
  if (session.capture_hold_id) {
    stmts.push(
      e.DB.prepare("UPDATE transfer_holds SET status = 'released', resolved_at = ? WHERE id = ? AND status = 'active'").bind(now, session.capture_hold_id),
    );
  }
  await e.DB.batch(stmts);
  await enqueueGatewayEvent(e, session.company_id, session.id, "checkout.cancelled", { sessionId: session.id }, now);
  return formatCheckoutSession((await e.DB.prepare("SELECT * FROM gateway_checkout_sessions WHERE id = ?").bind(session.id).first<CheckoutSessionRow>())!);
}

export async function syncCheckoutOnTransferChange(
  e: Env,
  transferId: string,
  nextTransferStatus: "settled" | "failed" | "cancelled",
  now = seconds(),
) {
  const session = await e.DB.prepare(
    "SELECT * FROM gateway_checkout_sessions WHERE transfer_id = ? AND status = 'processing'",
  )
    .bind(transferId)
    .first<CheckoutSessionRow>();
  if (!session) return;
  const nextStatus = nextTransferStatus === "settled" ? "completed" : "failed";
  await e.DB.prepare(
    "UPDATE gateway_checkout_sessions SET status = ?, completed_at = ? WHERE id = ? AND status = 'processing'",
  )
    .bind(nextStatus, nextStatus === "completed" ? now : null, session.id)
    .run();
  await enqueueGatewayEvent(
    e,
    session.company_id,
    session.id,
    nextStatus === "completed" ? "checkout.completed" : "checkout.failed",
    { sessionId: session.id, transferId, status: nextStatus },
    now,
  );
}

export async function expireDueCheckoutSessions(e: Env, now = seconds()): Promise<number> {
  let count = 0;
  const openDue = await dueItems(
    e,
    "gateway_checkout_expire",
    "SELECT id AS item_id, id, company_id FROM gateway_checkout_sessions WHERE status = 'open' AND expires_at <= ?",
    [now],
    25,
  );
  for (const item of openDue) {
    await attemptJob(e, "gateway_checkout_expire", item, now, async () => {
      await e.DB.prepare("UPDATE gateway_checkout_sessions SET status = 'expired' WHERE id = ? AND status = 'open'")
        .bind(String(item.id))
        .run();
      await enqueueGatewayEvent(e, String(item.company_id), String(item.id), "checkout.expired", { sessionId: item.id }, now);
      count++;
      return { state: "complete" };
    });
  }

  const capDue = await dueItems(
    e,
    "gateway_capture_expire",
    "SELECT id AS item_id, id, company_id, capture_hold_id FROM gateway_checkout_sessions WHERE status = 'awaiting_capture' AND capture_expires_at <= ?",
    [now],
    25,
  );
  for (const item of capDue) {
    await attemptJob(e, "gateway_capture_expire", item, now, async () => {
      await e.DB.batch([
        e.DB.prepare("UPDATE transfer_holds SET status = 'released', resolved_at = ? WHERE id = ? AND status = 'active'").bind(now, String(item.capture_hold_id)),
        e.DB.prepare("UPDATE gateway_checkout_sessions SET status = 'expired' WHERE id = ? AND status = 'awaiting_capture'").bind(String(item.id)),
      ]);
      await enqueueGatewayEvent(e, String(item.company_id), String(item.id), "checkout.capture_expired", { sessionId: item.id }, now);
      count++;
      return { state: "complete" };
    });
  }
  return count;
}
