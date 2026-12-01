/** Server-only example. Importing this file makes no requests. */
export class CompanyBankingClient {
  constructor({ getDelegatedToken, origin = "https://bank.joe-univer.se" }) {
    if (new URL(origin).protocol !== "https:") throw new Error("Use the Banking HTTPS origin.");
    this.origin = new URL(origin).origin;
    this.getDelegatedToken = getDelegatedToken;
  }
  async request(path, { body, operationKey } = {}) {
    if (body !== undefined && !/^[A-Za-z0-9_-]{8,128}$/.test(operationKey ?? ""))
      throw new Error("Persist an operation key before requesting a write.");
    const token = await this.getDelegatedToken(); // JoeAuth target-specific delegated token
    const response = await fetch(`${this.origin}/v2${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : {
        "content-type": "application/json", "idempotency-key": operationKey,
      }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20000), redirect: "error",
    });
    const result = await response.json();
    if (!response.ok) {
      const error = new Error(result.error?.message ?? "Banking request failed.");
      Object.assign(error, { status: response.status, code: result.error?.code, operationKey });
      throw error; // Keep the same key and body after a lost/ambiguous reply.
    }
    return result.data;
  }
  balances(companyId) { return this.request(`/companies/${encodeURIComponent(companyId)}/accounts`); }
  transactions(companyId, before) {
    return this.request(`/companies/${encodeURIComponent(companyId)}/transactions${before ? `?before=${encodeURIComponent(before)}` : ""}`);
  }
  pay(companyId, payment, operationKey) {
    return this.request(`/companies/${encodeURIComponent(companyId)}/transfers`, { body: payment, operationKey });
  }
  requestSubscription(companyId, productId, operationKey) {
    return this.request(`/companies/${encodeURIComponent(companyId)}/subscriptions`, { body: { productId }, operationKey });
  }
  collectDuePeriod(companyId, subscriptionId, operationKey) {
    return this.request(`/companies/${encodeURIComponent(companyId)}/subscriptions/${encodeURIComponent(subscriptionId)}/collect`, { body: {}, operationKey });
  }
}
