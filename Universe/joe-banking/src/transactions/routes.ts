import type { Customer, Env } from "../env";
import { ApiError, idempotencyKey, json, readBody, textField } from "../http";
import { seconds } from "../../../shared/economy/runtime";
import { rateLimit } from "../banking";
import { demoEnabled } from "../auth";
import { getTransactionConfig, transactionCoreInstalled, updateTransactionConfig } from "./config";
import {
  createAccount,
  formatAccount,
  getAccountByNumber,
  listAccounts,
  resolveAccountNumber,
  updateAccount,
} from "./accounts";
import {
  cancelTransfer,
  coreReconciliation,
  createTransfer,
  getTransferByNumber,
  listTransfers,
  loadTransferWithNumbers,
  refundTransfer,
  settleTransfer,
} from "./transfers";
import {
  cancelBill,
  createBill,
  getBillByNumber,
  issueBill,
  listBills,
  payBill,
} from "./bills";
import {
  authenticateServiceCredential,
  createServiceCredential,
  listServiceCredentials,
  requireAccountAccess,
  requireAdmin,
  requireScope,
  revokeServiceCredential,
  rotateServiceCredential,
  sessionAuthContext,
  type CoreAuthContext,
} from "./service-auth";

export async function handleTransactionCore(
  r: Request,
  e: Env,
  sessionCustomer?: Customer,
): Promise<Response | null> {
  const u = new URL(r.url);
  const isV2 = u.pathname.startsWith("/v2/core");
  const isV1 = u.pathname.startsWith("/v1/core");
  if (!isV2 && !isV1) return null;

  if (!(await transactionCoreInstalled(e))) {
    throw new ApiError(
      503,
      "CORE_MIGRATION_REQUIRED",
      "Install database migration 0016 to enable the reformed transaction system.",
    );
  }

  let auth: CoreAuthContext;
  if (isV2) {
    const credAuth = await authenticateServiceCredential(r, e);
    if (!credAuth) {
      throw new ApiError(
        401,
        "CREDENTIAL_REQUIRED",
        "Provide a valid Bearer jbk_... service credential.",
      );
    }
    auth = credAuth;
  } else {
    if (!sessionCustomer) {
      throw new ApiError(401, "AUTH_REQUIRED", "Sign in to access Joe Banking.");
    }
    auth = sessionAuthContext(sessionCustomer);
  }

  await rateLimit(e, `${auth.principalType}:${auth.initiatorId}`, "core-api", 120);

  const path = u.pathname.slice(isV2 ? "/v2/core".length : "/v1/core".length) || "/";
  const now = seconds();

  // Config & Reconciliation
  if (path === "/reconciliation" && r.method === "GET") {
    requireAdmin(auth);
    return json(await coreReconciliation(e));
  }
  if (path === "/config") {
    if (r.method === "GET") {
      requireScope(auth, "core:config:read");
      return json(await getTransactionConfig(e));
    }
    if (r.method === "PATCH") {
      requireScope(auth, "core:config:write");
      requireAdmin(auth);
      const body = await readBody(r);
      return json(await updateTransactionConfig(e, auth.initiatorId, body, now));
    }
  }

  // Accounts
  if (path === "/accounts/resolve" && r.method === "GET") {
    requireScope(auth, "core:accounts:read");
    const num = textField(u.searchParams.get("accountNumber"), "accountNumber", 32);
    return json(await resolveAccountNumber(e, num));
  }
  if (path === "/accounts") {
    if (r.method === "GET") {
      return json(
        await listAccounts(e, auth, {
          ownerType: u.searchParams.get("ownerType"),
          ownerId: u.searchParams.get("ownerId"),
        }),
      );
    }
    if (r.method === "POST") {
      return json(await createAccount(e, auth, await readBody(r), now), 201);
    }
  }
  const accountMatch = /^\/accounts\/([A-Za-z0-9-]+)$/.exec(path);
  if (accountMatch) {
    const accountNumber = accountMatch[1];
    if (r.method === "GET") {
      requireScope(auth, "core:accounts:read");
      const acct = await getAccountByNumber(e, accountNumber);
      if (!acct) throw new ApiError(404, "ACCOUNT_NOT_FOUND", "Account not found.");
      await requireAccountAccess(e, auth, acct);
      return json(formatAccount(acct));
    }
    if (r.method === "PATCH") {
      return json(await updateAccount(e, auth, accountNumber, await readBody(r), now));
    }
  }

  // Transfers
  if (path === "/transfers") {
    if (r.method === "GET") {
      return json(
        await listTransfers(e, auth, {
          accountNumber: u.searchParams.get("accountNumber"),
          status: u.searchParams.get("status"),
          direction: u.searchParams.get("direction"),
          limit: u.searchParams.has("limit") ? Number(u.searchParams.get("limit")) : undefined,
        }),
      );
    }
    if (r.method === "POST") {
      const body = await readBody(r);
      const result = await createTransfer(
        e,
        auth,
        body as unknown as Parameters<typeof createTransfer>[2],
        idempotencyKey(r),
        now,
      );
      return json(result.transfer, result.replayed ? 200 : 201);
    }
  }
  const txMatch = /^\/transfers\/([A-Za-z0-9-]+)$/.exec(path);
  if (txMatch && r.method === "GET") {
    return json(await getTransferByNumber(e, auth, txMatch[1]));
  }
  const txAction = /^\/transfers\/([A-Za-z0-9-]+)\/(cancel|refund|clear)$/.exec(path);
  if (txAction && r.method === "POST") {
    const txNumber = txAction[1];
    const action = txAction[2];
    const body = await readBody(r).catch(() => ({} as Record<string, unknown>));
    if (action === "cancel") {
      return json(
        await cancelTransfer(
          e,
          auth,
          txNumber,
          typeof body.reason === "string" ? body.reason : "",
          now,
        ),
      );
    }
    if (action === "refund") {
      const result = await refundTransfer(
        e,
        auth,
        txNumber,
        {
          amountCents: typeof body.amountCents === "number" ? body.amountCents : undefined,
          reason: typeof body.reason === "string" ? body.reason : undefined,
        },
        idempotencyKey(r),
        now,
      );
      return json(result.transfer ?? result, result.replayed ? 200 : 201);
    }
    if (action === "clear") {
      if (!auth.isAdmin && !demoEnabled(r, e)) {
        throw new ApiError(403, "ADMIN_REQUIRED", "Manual clearing requires an administrator or local demo environment.");
      }
      const row = await loadTransferWithNumbers(e, "t.transaction_number = ?", txNumber.trim().toUpperCase());
      if (!row) throw new ApiError(404, "TRANSFER_NOT_FOUND", "Transaction not found.");
      return json(await settleTransfer(e, row.id, now));
    }
  }

  // Bills
  if (path === "/bills") {
    if (r.method === "GET") {
      return json(
        await listBills(e, auth, {
          role: u.searchParams.get("role"),
          status: u.searchParams.get("status"),
          limit: u.searchParams.has("limit") ? Number(u.searchParams.get("limit")) : undefined,
        }),
      );
    }
    if (r.method === "POST") {
      return json(await createBill(e, auth, await readBody(r), now), 201);
    }
  }
  const billMatch = /^\/bills\/([A-Za-z0-9-]+)$/.exec(path);
  if (billMatch && r.method === "GET") {
    return json(await getBillByNumber(e, auth, billMatch[1]));
  }
  const billAction = /^\/bills\/([A-Za-z0-9-]+)\/(issue|pay|cancel)$/.exec(path);
  if (billAction && r.method === "POST") {
    const billNumber = billAction[1];
    const action = billAction[2];
    const body = await readBody(r).catch(() => ({} as Record<string, unknown>));
    if (action === "issue") {
      return json(await issueBill(e, auth, billNumber, now));
    }
    if (action === "cancel") {
      return json(await cancelBill(e, auth, billNumber, typeof body.reason === "string" ? body.reason : "", now));
    }
    if (action === "pay") {
      const result = await payBill(
        e,
        auth,
        billNumber,
        {
          sourceAccountNumber: typeof body.sourceAccountNumber === "string" ? body.sourceAccountNumber : undefined,
          settlementMode:
            body.settlementMode === "instant" || body.settlementMode === "standard" || body.settlementMode === "scheduled"
              ? body.settlementMode
              : undefined,
          settleAt: typeof body.settleAt === "number" ? body.settleAt : undefined,
        },
        idempotencyKey(r),
        now,
      );
      return json(result, result.replayed ? 200 : 201);
    }
  }

  // Service Credentials
  if (path === "/credentials") {
    if (r.method === "GET") {
      return json(
        await listServiceCredentials(e, auth, {
          ownerType: u.searchParams.get("ownerType"),
          ownerId: u.searchParams.get("ownerId"),
        }),
      );
    }
    if (r.method === "POST") {
      return json(await createServiceCredential(e, auth, await readBody(r), now), 201);
    }
  }
  const credRevoke = /^\/credentials\/([A-Za-z0-9_-]+)\/revoke$/.exec(path);
  if (credRevoke && r.method === "POST") {
    return json(await revokeServiceCredential(e, auth, credRevoke[1], now));
  }
  const credRotate = /^\/credentials\/([A-Za-z0-9_-]+)\/rotate$/.exec(path);
  if (credRotate && r.method === "POST") {
    return json(await rotateServiceCredential(e, auth, credRotate[1], now));
  }

  // Events (scoped to caller's accessible accounts/companies unless admin)
  if (path === "/events" && r.method === "GET") {
    requireScope(auth, "core:events:read");
    const limit = Math.min(Math.max(Number(u.searchParams.get("limit") ?? 50), 1), 100);
    const kindPrefix = u.searchParams.get("kind") ?? "";
    const rows = await e.DB.prepare(
      `SELECT event_id AS id, source_operation_id AS sourceOperationId, kind, payload_json AS payload, created_at AS createdAt
       FROM economy_outbox
       WHERE (kind LIKE 'transfer.%' OR kind LIKE 'bill.%')
         AND (? = '' OR kind = ?)
       ORDER BY created_at DESC, event_id DESC
       LIMIT ?`,
    )
      .bind(kindPrefix, kindPrefix, Math.min(limit * 4, 400))
      .all<{ id: string; sourceOperationId: string; kind: string; payload: string; createdAt: number }>();

    if (auth.isAdmin) {
      return json(
        rows.results.slice(0, limit).map((row) => ({
          id: row.id,
          sourceOperationId: row.sourceOperationId,
          kind: row.kind,
          payload: JSON.parse(row.payload),
          createdAt: row.createdAt,
        })),
      );
    }

    const myAccounts = await listAccounts(e, auth);
    const myNumbers = new Set(myAccounts.map((a) => a.accountNumber));
    const myOwnerIds = new Set(myAccounts.map((a) => a.ownerId));
    if (auth.ownerScope) myOwnerIds.add(auth.ownerScope.ownerId);
    else if (auth.actorCustomerId) myOwnerIds.add(auth.actorCustomerId);

    const visible = [];
    for (const row of rows.results) {
      const payload = JSON.parse(row.payload) as Record<string, unknown>;
      const src = typeof payload.sourceAccountNumber === "string" ? payload.sourceAccountNumber : null;
      const dst = typeof payload.destinationAccountNumber === "string" ? payload.destinationAccountNumber : null;
      const issuer = typeof payload.issuerId === "string" ? payload.issuerId : null;
      const recipient = typeof payload.recipientId === "string" ? payload.recipientId : null;
      if (
        (src && myNumbers.has(src)) ||
        (dst && myNumbers.has(dst)) ||
        (issuer && myOwnerIds.has(issuer)) ||
        (recipient && myOwnerIds.has(recipient))
      ) {
        visible.push({
          id: row.id,
          sourceOperationId: row.sourceOperationId,
          kind: row.kind,
          payload,
          createdAt: row.createdAt,
        });
        if (visible.length >= limit) break;
      }
    }
    return json(visible);
  }

  throw new ApiError(404, "NOT_FOUND", "Unknown transaction core endpoint.");
}
