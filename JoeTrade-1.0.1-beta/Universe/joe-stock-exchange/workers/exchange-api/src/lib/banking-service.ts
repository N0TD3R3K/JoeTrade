import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Env } from "../env";
import { HttpError } from "./http";

const keys = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
/** Read-only ownership bridge. Browser sessions cannot impersonate Banking. */
export async function authorizeBankingService(r: Request, e: Env) {
  if (r.headers.has("origin"))
    throw new HttpError(403, "SERVICE_ONLY", "A Banking server identity is required.");
  const supplied = r.headers.get("x-local-service-secret");
  const hash = async (s: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  if (e.ENVIRONMENT === "local" && e.LOCAL_DEMO === "true" &&
      ["localhost", "127.0.0.1"].includes(new URL(r.url).hostname) &&
      supplied && (e.LOCAL_SERVICE_SECRET?.length ?? 0) >= 32) {
    const [a, b] = await Promise.all([hash(supplied), hash(e.LOCAL_SERVICE_SECRET!)]);
    if (a.every((v, i) => v === b[i])) return;
  }
  if (!e.BANKING_CLIENT_ID || !e.BANKING_APP_ID || !e.JOEAUTH_ISSUER)
    throw new HttpError(503, "BANKING_SERVICE_NOT_CONFIGURED", "Banking company access is not configured.");
  try {
    let jwks = keys.get(e.JOEAUTH_ISSUER);
    if (!jwks) {
      jwks = createRemoteJWKSet(new URL(`${e.JOEAUTH_ISSUER}/.well-known/jwks.json`));
      keys.set(e.JOEAUTH_ISSUER, jwks);
    }
    const { payload: p, protectedHeader: h } = await jwtVerify(
      (r.headers.get("authorization") ?? "").replace(/^Bearer /, ""), jwks,
      { issuer: e.JOEAUTH_ISSUER, audience: e.JOEAUTH_ISSUER, algorithms: ["EdDSA"], requiredClaims: ["sub", "iat", "exp", "jti"] },
    );
    if (!h.kid || p.aud !== e.JOEAUTH_ISSUER || Number(p.iat) > Date.now() / 1000 + 5 ||
        p.token_type !== "app" || p.client_id !== e.BANKING_CLIENT_ID ||
        p.app_id !== e.BANKING_APP_ID || p.sub !== e.BANKING_CLIENT_ID) throw new Error();
  } catch {
    throw new HttpError(401, "INVALID_BANKING_SERVICE", "Banking service identity could not be verified.");
  }
}
