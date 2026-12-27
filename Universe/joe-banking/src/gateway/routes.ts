import type { Customer, Env } from "../env";
import { ApiError, idempotencyKey, json, readBody, textField } from "../http";
import { seconds } from "../../../shared/economy/runtime";
import { authenticateServiceCredential, requireAdmin, sessionAuthContext, type CoreAuthContext } from "../transactions/service-auth";
import { gatewayInstalled, getGatewayConfig, updateGatewayConfig } from "./config";
import { getMerchantProfile, getMerchantRow, upsertMerchantProfile } from "./merchants";
import {
  createWebhookEndpoint,
  listWebhookDeliveries,
  listWebhookEndpoints,
  replayWebhookDelivery,
  updateWebhookEndpoint,
} from "./webhooks";
import {
  authorizeCheckoutSession,
  cancelCheckoutSession,
  captureCheckoutSession,
  createCheckoutSession,
  declineCheckoutSession,
  getCheckoutSessionForMerchant,
  getCheckoutSessionPublic,
  listCheckoutSessions,
} from "./checkout";
import {
  cancelSubscription,
  chargeMandate,
  createSubscription,
  getMandate,
  listMandatesForCompany,
  listMandatesForCustomer,
  listSubscriptions,
  pauseMandate,
  resumeMandate,
  revokeMandate,
  updateMandateFundingAccount,
} from "./mandates";

export async function handleGateway(
  r: Request,
  e: Env,
  sessionCustomer?: Customer,
): Promise<Response | null> {
  const u = new URL(r.url);
  const isEmbed = u.pathname.startsWith("/embed/checkout/");
  const isPublic = u.pathname.startsWith("/v1/gateway/public/");
  const isV2 = u.pathname.startsWith("/v2/gateway");
  const isV1 = u.pathname.startsWith("/v1/gateway");
  if (!isEmbed && !isPublic && !isV2 && !isV1) return null;

  if (!(await gatewayInstalled(e))) {
    throw new ApiError(503, "GATEWAY_MIGRATION_REQUIRED", "Install migration 0017 to enable the payment gateway.");
  }

  // Embedded checkout HTML with strict per-merchant CSP frame-ancestors
  if (isEmbed && r.method === "GET") {
    const config = await getGatewayConfig(e);
    if (!config.allowEmbeddedCheckout) {
      return new Response("Embedded checkout is disabled.", { status: 403 });
    }
    const sessionId = u.pathname.slice("/embed/checkout/".length).split("/")[0];
    const row = await e.DB.prepare("SELECT company_id FROM gateway_checkout_sessions WHERE id = ?")
      .bind(sessionId)
      .first<{ company_id: string }>();
    if (!row) return new Response("Checkout session not found.", { status: 404 });
    const merchant = await getMerchantRow(e, row.company_id);
    const allowedEmbeds = merchant ? (JSON.parse(merchant.allowed_embed_origins_json) as string[]) : [];
    const reqOrigin = u.searchParams.get("origin") ?? (r.headers.get("referer") ? new URL(r.headers.get("referer")!).origin : "");
    if (!reqOrigin || !allowedEmbeds.includes(reqOrigin)) {
      return new Response("Origin is not allowed to embed this checkout.", { status: 403 });
    }
    const asset = await e.ASSETS.fetch(new Request(new URL("/", u.origin)));
    const headers = new Headers(asset.headers);
    headers.set(
      "content-security-policy",
      `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors ${reqOrigin}; form-action 'self'`,
    );
    return new Response(asset.body, { status: asset.status, headers });
  }

  // Public read-only checkout preview via client token
  if (isPublic && r.method === "GET") {
    const match = /^\/v1\/gateway\/public\/checkout-sessions\/([A-Za-z0-9_-]+)$/.exec(u.pathname);
    if (match) {
      const token = r.headers.get("x-checkout-client-token") ?? u.searchParams.get("ct");
      return json(await getCheckoutSessionPublic(e, match[1], token));
    }
    throw new ApiError(404, "NOT_FOUND", "Unknown public gateway endpoint.");
  }

  let auth: CoreAuthContext;
  if (isV2) {
    const cred = await authenticateServiceCredential(r, e);
    if (!cred) throw new ApiError(401, "CREDENTIAL_REQUIRED", "Provide a valid Bearer jbk_... service credential.");
    auth = cred;
  } else {
    if (!sessionCustomer) throw new ApiError(401, "AUTH_REQUIRED", "Sign in to access Joe Banking.");
    auth = sessionAuthContext(sessionCustomer);
  }

  const path = u.pathname.slice(isV2 ? "/v2/gateway".length : "/v1/gateway".length) || "/";
  const now = seconds();

  // Config (admin-only write)
  if (path === "/config") {
    if (r.method === "GET") return json(await getGatewayConfig(e));
    if (r.method === "PATCH") {
      requireAdmin(auth);
      return json(await updateGatewayConfig(e, auth.initiatorId, await readBody(r), now));
    }
  }

  // Merchant profile
  const merchantMatch = /^\/merchants\/([^/]+)$/.exec(path);
  if (merchantMatch) {
    const cid = decodeURIComponent(merchantMatch[1]);
    if (r.method === "GET") return json(await getMerchantProfile(e, auth, cid));
    if (r.method === "PUT" || r.method === "PATCH") {
      return json(await upsertMerchantProfile(e, auth, cid, await readBody(r), now));
    }
  }

  // Webhooks
  const whListMatch = /^\/merchants\/([^/]+)\/webhooks$/.exec(path);
  if (whListMatch) {
    const cid = decodeURIComponent(whListMatch[1]);
    if (r.method === "GET") return json(await listWebhookEndpoints(e, auth, cid));
    if (r.method === "POST") return json(await createWebhookEndpoint(e, auth, cid, await readBody(r), now), 201);
  }
  const whItemMatch = /^\/webhooks\/([^/]+)$/.exec(path);
  if (whItemMatch && (r.method === "PATCH" || r.method === "PUT")) {
    return json(await updateWebhookEndpoint(e, auth, whItemMatch[1], await readBody(r)));
  }
  const whDelivMatch = /^\/merchants\/([^/]+)\/webhook-deliveries$/.exec(path);
  if (whDelivMatch && r.method === "GET") {
    return json(await listWebhookDeliveries(e, auth, decodeURIComponent(whDelivMatch[1])));
  }
  const whReplayMatch = /^\/webhook-deliveries\/([^/]+)\/replay$/.exec(path);
  if (whReplayMatch && r.method === "POST") {
    return json(await replayWebhookDelivery(e, auth, whReplayMatch[1], now));
  }

  // Checkout Sessions
  if (path === "/checkout-sessions") {
    if (r.method === "POST") {
      const result = await createCheckoutSession(e, auth, await readBody(r), idempotencyKey(r), now);
      return json(result, result.replayed ? 200 : 201);
    }
    if (r.method === "GET") {
      const cid = textField(u.searchParams.get("companyId"), "companyId", 128);
      return json(await listCheckoutSessions(e, auth, cid));
    }
  }
  const csMatch = /^\/checkout-sessions\/([A-Za-z0-9_-]+)$/.exec(path);
  if (csMatch && r.method === "GET") {
    return json(await getCheckoutSessionForMerchant(e, auth, csMatch[1]));
  }
  const csAction = /^\/checkout-sessions\/([A-Za-z0-9_-]+)\/(authorize|decline|capture|cancel)$/.exec(path);
  if (csAction && r.method === "POST") {
    const [, sid, action] = csAction;
    if (action === "authorize") {
      if (!sessionCustomer) throw new ApiError(403, "USER_SESSION_REQUIRED", "Only an authenticated payer can authorize checkout.");
      const body = await readBody(r);
      return json(await authorizeCheckoutSession(e, sessionCustomer, sid, textField(body.fundingAccountNumber, "fundingAccountNumber", 32), now));
    }
    if (action === "decline") {
      return json(await declineCheckoutSession(e, sid, now));
    }
    if (action === "capture") {
      return json(await captureCheckoutSession(e, auth, sid, idempotencyKey(r), now));
    }
    if (action === "cancel") {
      return json(await cancelCheckoutSession(e, auth, sid, now));
    }
  }

  // Mandates
  if (path === "/mandates" && r.method === "GET") {
    const cid = u.searchParams.get("companyId");
    if (cid) return json(await listMandatesForCompany(e, auth, cid));
    if (sessionCustomer) return json(await listMandatesForCustomer(e, sessionCustomer.id));
    throw new ApiError(400, "INVALID_FIELD", "Provide companyId or sign in as a payer.");
  }
  const mndMatch = /^\/mandates\/([A-Za-z0-9_-]+)$/.exec(path);
  if (mndMatch) {
    if (r.method === "GET") return json(await getMandate(e, auth, mndMatch[1]));
    if (r.method === "PATCH") {
      if (!sessionCustomer) throw new ApiError(403, "USER_SESSION_REQUIRED", "Only the payer can update mandate funding.");
      const body = await readBody(r);
      return json(await updateMandateFundingAccount(e, sessionCustomer, mndMatch[1], textField(body.fundingAccountNumber, "fundingAccountNumber", 32)));
    }
  }
  const mndAction = /^\/mandates\/([A-Za-z0-9_-]+)\/(pause|resume|revoke|charges)$/.exec(path);
  if (mndAction && r.method === "POST") {
    const [, mid, action] = mndAction;
    if (action === "pause") return json(await pauseMandate(e, auth, mid));
    if (action === "resume") return json(await resumeMandate(e, auth, mid));
    if (action === "revoke") return json(await revokeMandate(e, auth, mid, now));
    if (action === "charges") {
      const body = await readBody(r);
      const res = await chargeMandate(
        e,
        auth,
        mid,
        {
          amountCents: Number(body.amountCents),
          description: typeof body.description === "string" ? body.description : undefined,
          settlementMode: body.settlementMode === "standard" ? "standard" : "instant",
        },
        idempotencyKey(r),
        now,
      );
      return json(res.charge, res.replayed ? 200 : 201);
    }
  }

  // Subscriptions
  if (path === "/subscriptions") {
    if (r.method === "GET") return json(await listSubscriptions(e, auth, u.searchParams.get("companyId")));
    if (r.method === "POST") return json(await createSubscription(e, auth, await readBody(r), now), 201);
  }
  const subCancel = /^\/subscriptions\/([A-Za-z0-9_-]+)\/cancel$/.exec(path);
  if (subCancel && r.method === "POST") {
    return json(await cancelSubscription(e, auth, subCancel[1], now));
  }

  throw new ApiError(404, "NOT_FOUND", "Unknown gateway endpoint.");
}
