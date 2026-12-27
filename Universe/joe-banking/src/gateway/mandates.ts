import type { Customer, Env } from "../env";
import { ApiError, amountField, textField } from "../http";
import { seconds } from "../../../shared/economy/runtime";
import { dueItems, attemptJob } from "../economy/jobs";
import { getAccountById, getAccountByNumber } from "../transactions/accounts";
import { createTransfer } from "../transactions/transfers";
import { createBill } from "../transactions/bills";
import { requireOwnerAccess, requireScope, type CoreAuthContext } from "../transactions/service-auth";
import { getGatewayConfig, nextGatewayNumber } from "./config";
import { enqueueGatewayEvent } from "./webhooks";

export interface MandateRow {
  id: string;
  mandate_number: string;
  company_id: string;
  destination_account_id: string;
  customer_id: string;
  funding_account_id: string;
  kind: "fixed_recurring" | "usage_based";
  fixed_amount_cents: number | null;
  interval_days: number | null;
  max_charge_cents: number;
  period_cap_cents: number | null;
  period_days: number | null;
  terms_summary: string;
  terms_hash: string;
  checkout_session_id: string | null;
  status: "active" | "paused" | "revoked" | "expired";
  expires_at: number | null;
  revoked_at: number | null;
  revoked_by: string | null;
  created_at: number;
}

export interface SubscriptionRow {
  id: string;
  subscription_number: string;
  mandate_id: string;
  company_id: string;
  customer_id: string;
  title: string;
  amount_cents: number;
  interval_days: number;
  status: "active" | "past_due" | "paused" | "cancelled" | "ended";
  current_period_start: number;
  current_period_end: number;
  next_charge_at: number | null;
  retry_count: number;
  next_retry_at: number | null;
  cancel_at_period_end: number;
  created_at: number;
  cancelled_at: number | null;
}

export function formatMandate(r: MandateRow, fundingAccountNumber?: string | null) {
  return {
    id: r.id,
    mandateNumber: r.mandate_number,
    companyId: r.company_id,
    destinationAccountId: r.destination_account_id,
    customerId: r.customer_id,
    fundingAccountId: r.funding_account_id,
    fundingAccountNumber: fundingAccountNumber ?? null,
    kind: r.kind,
    fixedAmountCents: r.fixed_amount_cents,
    intervalDays: r.interval_days,
    maxChargeCents: r.max_charge_cents,
    periodCapCents: r.period_cap_cents,
    periodDays: r.period_days,
    termsSummary: r.terms_summary,
    status: r.status,
    expiresAt: r.expires_at,
    revokedAt: r.revoked_at,
    createdAt: r.created_at,
  };
}

export function formatSubscription(r: SubscriptionRow) {
  return {
    id: r.id,
    subscriptionNumber: r.subscription_number,
    mandateId: r.mandate_id,
    companyId: r.company_id,
    customerId: r.customer_id,
    title: r.title,
    amountCents: r.amount_cents,
    intervalDays: r.interval_days,
    status: r.status,
    currentPeriodStart: r.current_period_start,
    currentPeriodEnd: r.current_period_end,
    nextChargeAt: r.next_charge_at,
    retryCount: r.retry_count,
    nextRetryAt: r.next_retry_at,
    cancelAtPeriodEnd: r.cancel_at_period_end === 1,
    createdAt: r.created_at,
    cancelledAt: r.cancelled_at,
  };
}

export async function listMandatesForCustomer(e: Env, customerId: string) {
  const rows = await e.DB.prepare(
    `SELECT m.*, a.account_number AS funding_account_number
     FROM gateway_mandates m
     JOIN bank_account_registry a ON a.account_id = m.funding_account_id
     WHERE m.customer_id = ?
     ORDER BY m.created_at DESC LIMIT 100`,
  )
    .bind(customerId)
    .all<MandateRow & { funding_account_number: string }>();
  return rows.results.map((r) => formatMandate(r, r.funding_account_number));
}

export async function listMandatesForCompany(e: Env, auth: CoreAuthContext, companyId: string) {
  requireScope(auth, "gateway:mandates:read");
  await requireOwnerAccess(e, auth, "company", companyId);
  const rows = await e.DB.prepare(
    `SELECT m.*, a.account_number AS funding_account_number
     FROM gateway_mandates m
     JOIN bank_account_registry a ON a.account_id = m.funding_account_id
     WHERE m.company_id = ?
     ORDER BY m.created_at DESC LIMIT 100`,
  )
    .bind(companyId)
    .all<MandateRow & { funding_account_number: string }>();
  return rows.results.map((r) => formatMandate(r, r.funding_account_number));
}

export async function getMandate(e: Env, auth: CoreAuthContext, mandateId: string) {
  const row = await e.DB.prepare(
    `SELECT m.*, a.account_number AS funding_account_number
     FROM gateway_mandates m
     JOIN bank_account_registry a ON a.account_id = m.funding_account_id
     WHERE m.id = ? OR m.mandate_number = ?`,
  )
    .bind(mandateId, mandateId.toUpperCase())
    .first<MandateRow & { funding_account_number: string }>();
  if (!row) throw new ApiError(404, "MANDATE_NOT_FOUND", "Billing mandate not found.");
  const isOwner = auth.actorCustomerId === row.customer_id;
  if (!isOwner) {
    requireScope(auth, "gateway:mandates:read");
    await requireOwnerAccess(e, auth, "company", row.company_id);
  }
  return formatMandate(row, row.funding_account_number);
}

export async function updateMandateFundingAccount(
  e: Env,
  customer: Customer,
  mandateId: string,
  accountNumber: string,
) {
  const mandate = await e.DB.prepare("SELECT * FROM gateway_mandates WHERE id = ? OR mandate_number = ?")
    .bind(mandateId, mandateId.toUpperCase())
    .first<MandateRow>();
  if (!mandate) throw new ApiError(404, "MANDATE_NOT_FOUND", "Billing mandate not found.");
  if (mandate.customer_id !== customer.id) throw new ApiError(403, "FORBIDDEN", "Only the payer can change the funding account.");
  if (mandate.status === "revoked") throw new ApiError(409, "MANDATE_REVOKED", "Revoked mandates cannot be updated.");

  const acct = await getAccountByNumber(e, accountNumber);
  if (!acct || acct.owner_type !== "member" || acct.owner_id !== customer.id || acct.status !== "active") {
    throw new ApiError(403, "INVALID_ACCOUNT", "Choose an active personal account.");
  }

  await e.DB.prepare("UPDATE gateway_mandates SET funding_account_id = ? WHERE id = ?")
    .bind(acct.account_id, mandate.id)
    .run();
  return formatMandate({ ...mandate, funding_account_id: acct.account_id }, acct.account_number);
}

export async function pauseMandate(e: Env, auth: CoreAuthContext, mandateId: string) {
  const mandate = await e.DB.prepare("SELECT * FROM gateway_mandates WHERE id = ? OR mandate_number = ?")
    .bind(mandateId, mandateId.toUpperCase())
    .first<MandateRow>();
  if (!mandate) throw new ApiError(404, "MANDATE_NOT_FOUND", "Billing mandate not found.");
  if (auth.actorCustomerId !== mandate.customer_id && !auth.isAdmin) {
    throw new ApiError(403, "FORBIDDEN", "Only the payer can pause this mandate.");
  }
  if (mandate.status !== "active") throw new ApiError(409, "INVALID_STATE", `Cannot pause mandate in status ${mandate.status}.`);
  await e.DB.prepare("UPDATE gateway_mandates SET status = 'paused' WHERE id = ?").bind(mandate.id).run();
  return formatMandate({ ...mandate, status: "paused" });
}

export async function resumeMandate(e: Env, auth: CoreAuthContext, mandateId: string) {
  const mandate = await e.DB.prepare("SELECT * FROM gateway_mandates WHERE id = ? OR mandate_number = ?")
    .bind(mandateId, mandateId.toUpperCase())
    .first<MandateRow>();
  if (!mandate) throw new ApiError(404, "MANDATE_NOT_FOUND", "Billing mandate not found.");
  if (auth.actorCustomerId !== mandate.customer_id && !auth.isAdmin) {
    throw new ApiError(403, "FORBIDDEN", "Only the payer can resume this mandate.");
  }
  if (mandate.status !== "paused") throw new ApiError(409, "INVALID_STATE", `Cannot resume mandate in status ${mandate.status}.`);
  await e.DB.prepare("UPDATE gateway_mandates SET status = 'active' WHERE id = ?").bind(mandate.id).run();
  return formatMandate({ ...mandate, status: "active" });
}

export async function revokeMandate(e: Env, auth: CoreAuthContext, mandateId: string, now = seconds()) {
  const mandate = await e.DB.prepare("SELECT * FROM gateway_mandates WHERE id = ? OR mandate_number = ?")
    .bind(mandateId, mandateId.toUpperCase())
    .first<MandateRow>();
  if (!mandate) throw new ApiError(404, "MANDATE_NOT_FOUND", "Billing mandate not found.");
  if (auth.actorCustomerId !== mandate.customer_id && !auth.isAdmin) {
    await requireOwnerAccess(e, auth, "company", mandate.company_id);
  }
  if (mandate.status === "revoked") return formatMandate(mandate);

  await e.DB.batch([
    e.DB.prepare("UPDATE gateway_mandates SET status = 'revoked', revoked_at = ?, revoked_by = ? WHERE id = ?")
      .bind(now, auth.initiatorId, mandate.id),
    e.DB.prepare("UPDATE gateway_subscriptions SET status = 'cancelled', next_charge_at = NULL, next_retry_at = NULL, cancelled_at = ? WHERE mandate_id = ? AND status IN ('active', 'past_due', 'paused')")
      .bind(now, mandate.id),
  ]);

  await enqueueGatewayEvent(
    e,
    mandate.company_id,
    mandate.id,
    "mandate.revoked",
    { mandateId: mandate.id, mandateNumber: mandate.mandate_number, revokedBy: auth.initiatorId },
    now,
  );
  return formatMandate({ ...mandate, status: "revoked", revoked_at: now, revoked_by: auth.initiatorId });
}

export async function chargeMandate(
  e: Env,
  auth: CoreAuthContext,
  mandateId: string,
  input: { amountCents: number; description?: string; settlementMode?: "instant" | "standard"; subscriptionId?: string | null; billId?: string | null },
  idempotencyKey: string,
  now = seconds(),
  bypassScopeCheck = false,
) {
  if (!bypassScopeCheck) requireScope(auth, "gateway:mandates:charge");
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey)) {
    throw new ApiError(400, "IDEMPOTENCY_REQUIRED", "Provide a valid Idempotency-Key.");
  }

  const mandate = await e.DB.prepare("SELECT * FROM gateway_mandates WHERE id = ? OR mandate_number = ?")
    .bind(mandateId, mandateId.toUpperCase())
    .first<MandateRow>();
  if (!mandate) throw new ApiError(404, "MANDATE_NOT_FOUND", "Billing mandate not found.");
  if (!bypassScopeCheck) await requireOwnerAccess(e, auth, "company", mandate.company_id);

  // Idempotency replay
  const existing = await e.DB.prepare(
    "SELECT * FROM gateway_mandate_charges WHERE mandate_id = ? AND idempotency_key = ?",
  )
    .bind(mandate.id, idempotencyKey)
    .first<Record<string, unknown>>();
  if (existing) {
    return { charge: existing, replayed: true };
  }

  if (mandate.status !== "active") {
    throw new ApiError(409, "MANDATE_NOT_ACTIVE", `Mandate is ${mandate.status} and cannot be charged.`);
  }
  if (mandate.expires_at !== null && mandate.expires_at <= now) {
    await e.DB.prepare("UPDATE gateway_mandates SET status = 'expired' WHERE id = ? AND status = 'active'").bind(mandate.id).run();
    throw new ApiError(409, "MANDATE_EXPIRED", "Mandate has expired.");
  }

  const amountCents = amountField(input.amountCents);
  if (amountCents > mandate.max_charge_cents) {
    throw new ApiError(403, "MANDATE_CAP_EXCEEDED", `Charge exceeds mandate per-charge cap (${mandate.max_charge_cents} cents).`);
  }

  if (mandate.period_cap_cents !== null) {
    const windowStart = now - (mandate.period_days ?? 30) * 86400;
    const spent = await e.DB.prepare(
      "SELECT COALESCE(SUM(amount_cents), 0) AS total FROM gateway_mandate_charges WHERE mandate_id = ? AND status IN ('pending', 'succeeded') AND created_at >= ?",
    )
      .bind(mandate.id, windowStart)
      .first<{ total: number }>();
    if ((spent?.total ?? 0) + amountCents > mandate.period_cap_cents) {
      throw new ApiError(403, "MANDATE_PERIOD_CAP_EXCEEDED", `Charge exceeds mandate period spending cap (${mandate.period_cap_cents} cents).`);
    }
  }

  const fundingAcct = (await getAccountById(e, mandate.funding_account_id))!;
  const destAcct = (await getAccountById(e, mandate.destination_account_id))!;
  const chargeId = `mch_${crypto.randomUUID().replaceAll("-", "")}`;
  const description = textField(input.description ?? mandate.terms_summary, "description", 300, false);

  const mandateAuth: CoreAuthContext = {
    principalType: "service_credential",
    initiatorType: "system",
    initiatorId: `mandate:${mandate.id}`,
    actorCustomerId: null,
    isAdmin: false,
    ownerScope: { ownerType: "member", ownerId: mandate.customer_id },
    allowedAccountIds: [fundingAcct.account_id],
    scopes: new Set(["core:transfers:write"]),
    credentialId: null,
    maxTransferCents: null,
    dailyBudgetCents: null,
  };

  try {
    const { transfer } = await createTransfer(
      e,
      mandateAuth,
      {
        sourceAccountNumber: fundingAcct.account_number,
        destinationAccountNumber: destAcct.account_number,
        amountCents,
        category: input.billId ? "bill_payment" : "payment",
        memo: description,
        externalReference: mandate.mandate_number,
        metadata: { mandateId: mandate.id, chargeId, subscriptionId: input.subscriptionId ?? null },
        settlementMode: input.settlementMode ?? "instant",
        billId: input.billId ?? null,
      },
      `mnd_chg_${chargeId}`,
      now,
    );

    await e.DB.prepare(
      `INSERT INTO gateway_mandate_charges (id, mandate_id, subscription_id, bill_id, transfer_id, amount_cents, description, idempotency_key, status, failure_code, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'succeeded', NULL, ?)`,
    )
      .bind(chargeId, mandate.id, input.subscriptionId ?? null, input.billId ?? null, transfer.id, amountCents, description, idempotencyKey, now)
      .run();

    await enqueueGatewayEvent(
      e,
      mandate.company_id,
      chargeId,
      "mandate.charge_succeeded",
      { chargeId, mandateId: mandate.id, amountCents, transferId: transfer.id, transactionNumber: transfer.transactionNumber },
      now,
    );

    return {
      charge: { id: chargeId, mandateId: mandate.id, transferId: transfer.id, transactionNumber: transfer.transactionNumber, amountCents, status: "succeeded" },
      transfer,
      replayed: false,
    };
  } catch (err) {
    const failureCode = err instanceof ApiError ? err.code : "CHARGE_FAILED";
    await e.DB.prepare(
      `INSERT INTO gateway_mandate_charges (id, mandate_id, subscription_id, bill_id, transfer_id, amount_cents, description, idempotency_key, status, failure_code, created_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 'failed', ?, ?)`,
    )
      .bind(chargeId, mandate.id, input.subscriptionId ?? null, input.billId ?? null, amountCents, description, idempotencyKey, failureCode, now)
      .run();
    await enqueueGatewayEvent(
      e,
      mandate.company_id,
      chargeId,
      "mandate.charge_failed",
      { chargeId, mandateId: mandate.id, amountCents, failureCode },
      now,
    );
    if (err instanceof ApiError) throw err;
    throw new ApiError(409, failureCode, "Mandate charge failed.");
  }
}

export async function createSubscription(
  e: Env,
  auth: CoreAuthContext,
  input: Record<string, unknown>,
  now = seconds(),
) {
  requireScope(auth, "gateway:subscriptions:manage");
  const mandateRef = textField(input.mandateId, "mandateId", 128);
  const mandate = await e.DB.prepare("SELECT * FROM gateway_mandates WHERE id = ? OR mandate_number = ?")
    .bind(mandateRef, mandateRef.toUpperCase())
    .first<MandateRow>();
  if (!mandate) throw new ApiError(404, "MANDATE_NOT_FOUND", "Billing mandate not found.");
  await requireOwnerAccess(e, auth, "company", mandate.company_id);
  if (mandate.status !== "active") {
    throw new ApiError(409, "MANDATE_NOT_ACTIVE", "Subscription requires an active mandate.");
  }

  const amountCents = amountField(input.amountCents ?? mandate.fixed_amount_cents ?? 0);
  if (amountCents > mandate.max_charge_cents) {
    throw new ApiError(403, "MANDATE_CAP_EXCEEDED", "Subscription amount exceeds mandate per-charge cap.");
  }
  const intervalDays = typeof input.intervalDays === "number" && Number.isSafeInteger(input.intervalDays) && input.intervalDays >= 1 && input.intervalDays <= 366
    ? input.intervalDays
    : mandate.interval_days ?? 30;
  const title = textField(input.title ?? mandate.terms_summary, "title", 180);
  const startAt = typeof input.startAt === "number" && Number.isSafeInteger(input.startAt) ? input.startAt : now;
  const periodEnd = startAt + intervalDays * 86400;

  const id = `sub_${crypto.randomUUID().replaceAll("-", "")}`;
  const subNumber = await nextGatewayNumber(e, "JBS");

  await e.DB.prepare(
    `INSERT INTO gateway_subscriptions
      (id, subscription_number, mandate_id, company_id, customer_id, title, amount_cents, interval_days, status, current_period_start, current_period_end, next_charge_at, retry_count, next_retry_at, cancel_at_period_end, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, 0, NULL, 0, ?)`,
  )
    .bind(id, subNumber, mandate.id, mandate.company_id, mandate.customer_id, title, amountCents, intervalDays, startAt, periodEnd, startAt, now)
    .run();

  return formatSubscription((await e.DB.prepare("SELECT * FROM gateway_subscriptions WHERE id = ?").bind(id).first<SubscriptionRow>())!);
}

export async function listSubscriptions(e: Env, auth: CoreAuthContext, companyId?: string | null) {
  if (companyId) {
    await requireOwnerAccess(e, auth, "company", companyId);
    const rows = await e.DB.prepare("SELECT * FROM gateway_subscriptions WHERE company_id = ? ORDER BY created_at DESC LIMIT 100")
      .bind(companyId)
      .all<SubscriptionRow>();
    return rows.results.map(formatSubscription);
  }
  if (!auth.actorCustomerId) return [];
  const rows = await e.DB.prepare("SELECT * FROM gateway_subscriptions WHERE customer_id = ? ORDER BY created_at DESC LIMIT 100")
    .bind(auth.actorCustomerId)
    .all<SubscriptionRow>();
  return rows.results.map(formatSubscription);
}

export async function cancelSubscription(e: Env, auth: CoreAuthContext, subscriptionId: string, now = seconds()) {
  const sub = await e.DB.prepare("SELECT * FROM gateway_subscriptions WHERE id = ? OR subscription_number = ?")
    .bind(subscriptionId, subscriptionId.toUpperCase())
    .first<SubscriptionRow>();
  if (!sub) throw new ApiError(404, "SUBSCRIPTION_NOT_FOUND", "Subscription not found.");
  if (auth.actorCustomerId !== sub.customer_id && !auth.isAdmin) {
    await requireOwnerAccess(e, auth, "company", sub.company_id);
  }
  if (sub.status === "cancelled") return formatSubscription(sub);
  await e.DB.prepare("UPDATE gateway_subscriptions SET status = 'cancelled', next_charge_at = NULL, next_retry_at = NULL, cancelled_at = ? WHERE id = ?")
    .bind(now, sub.id)
    .run();
  await enqueueGatewayEvent(e, sub.company_id, sub.id, "subscription.cancelled", { subscriptionId: sub.id, subscriptionNumber: sub.subscription_number }, now);
  return formatSubscription({ ...sub, status: "cancelled", next_charge_at: null, next_retry_at: null, cancelled_at: now });
}

export async function runDueSubscriptions(e: Env, now = seconds()): Promise<number> {
  const config = await getGatewayConfig(e);
  const due = await dueItems(
    e,
    "gateway_subscriptions",
    "SELECT id AS item_id, * FROM gateway_subscriptions WHERE (status = 'active' AND next_charge_at <= ?) OR (status = 'past_due' AND next_retry_at <= ?)",
    [now, now],
    20,
  );
  let processed = 0;

  for (const item of due) {
    await attemptJob(e, "gateway_subscriptions", item, now, async () => {
      const sub = item as unknown as SubscriptionRow;
      const mandate = await e.DB.prepare("SELECT * FROM gateway_mandates WHERE id = ?").bind(sub.mandate_id).first<MandateRow>();
      if (!mandate || mandate.status !== "active") {
        await e.DB.prepare("UPDATE gateway_subscriptions SET status = 'paused', next_charge_at = NULL, next_retry_at = NULL WHERE id = ?").bind(sub.id).run();
        return { state: "complete" };
      }

      const issuerAuth: CoreAuthContext = {
        principalType: "service_credential",
        initiatorType: "system",
        initiatorId: `sub:${sub.id}`,
        actorCustomerId: null,
        isAdmin: true,
        ownerScope: { ownerType: "company", ownerId: sub.company_id },
        allowedAccountIds: null,
        scopes: null,
        credentialId: null,
        maxTransferCents: null,
        dailyBudgetCents: null,
      };
      const destAcct = await getAccountById(e, mandate.destination_account_id);
      const bill = await createBill(
        e,
        issuerAuth,
        {
          issuerAccountNumber: destAcct?.account_number,
          recipientType: "member",
          recipientId: sub.customer_id,
          title: sub.title,
          amountCents: sub.amount_cents,
          dueAt: now,
          issue: true,
        },
        now,
      );

      try {
        await chargeMandate(
          e,
          issuerAuth,
          mandate.id,
          {
            amountCents: sub.amount_cents,
            description: `${sub.title} (${sub.subscription_number})`,
            settlementMode: "instant",
            subscriptionId: sub.id,
            billId: bill.id,
          },
          `sub_${sub.id}_${sub.current_period_start}_${sub.retry_count}`,
          now,
          true,
        );
        const nextStart = now;
        const nextEnd = nextStart + sub.interval_days * 86400;
        await e.DB.prepare(
          "UPDATE gateway_subscriptions SET status = 'active', current_period_start = ?, current_period_end = ?, next_charge_at = ?, retry_count = 0, next_retry_at = NULL WHERE id = ?",
        )
          .bind(nextStart, nextEnd, nextEnd, sub.id)
          .run();
        processed++;
        return { state: "complete" };
      } catch {
        const nextRetryIdx = sub.retry_count;
        const schedule = config.dunningScheduleSeconds;
        if (nextRetryIdx < schedule.length) {
          const nextRetryAt = now + schedule[nextRetryIdx];
          await e.DB.prepare(
            "UPDATE gateway_subscriptions SET status = 'past_due', retry_count = ?, next_retry_at = ? WHERE id = ?",
          )
            .bind(nextRetryIdx + 1, nextRetryAt, sub.id)
            .run();
          await enqueueGatewayEvent(e, sub.company_id, sub.id, "subscription.payment_failed", { subscriptionId: sub.id, retryCount: nextRetryIdx + 1, nextRetryAt }, now);
        } else {
          await e.DB.prepare(
            "UPDATE gateway_subscriptions SET status = ?, next_charge_at = NULL, next_retry_at = NULL WHERE id = ?",
          )
            .bind(config.dunningExhaustedAction, sub.id)
            .run();
          await enqueueGatewayEvent(e, sub.company_id, sub.id, "subscription.dunning_exhausted", { subscriptionId: sub.id, status: config.dunningExhaustedAction }, now);
        }
        return { state: "deferred" };
      }
    });
  }
  return processed;
}
