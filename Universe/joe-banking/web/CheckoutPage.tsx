import { useEffect, useState } from "react";
import { ShieldCheck, CheckCircle2, XCircle, AlertCircle } from "lucide-react";
import { api, money, type AuthState } from "./api";

interface PublicSession {
  id: string;
  mode: "payment" | "setup" | "payment_with_mandate";
  amountCents: number | null;
  currency: string;
  title: string;
  description: string;
  lineItems: Array<{ description?: string; quantity?: number; unitAmountCents?: number }>;
  captureMode: "automatic" | "manual";
  settlementMode: "standard" | "instant";
  mandateTerms: {
    kind: string;
    fixedAmountCents?: number | null;
    intervalDays?: number | null;
    maxChargeCents: number;
    periodCapCents?: number | null;
    termsSummary: string;
  } | null;
  returnUrl: string;
  cancelUrl: string;
  status: string;
  expiresAt: number;
  merchant: {
    companyId: string;
    displayName: string;
    supportUrl: string;
    allowedEmbedOrigins: string[];
  };
}

interface CoreAccount {
  accountNumber: string;
  label: string;
  accountType: string;
  status: string;
  availableCents: number;
}

export function CheckoutPage({ sessionId, embedded = false }: { sessionId: string; embedded?: boolean }) {
  const [session, setSession] = useState<PublicSession | null>(null);
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [accounts, setAccounts] = useState<CoreAccount[]>([]);
  const [selectedAccount, setSelectedAccount] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  const params = new URLSearchParams(window.location.search);
  const clientToken = params.get("ct") ?? "";
  const isPopup = params.get("popup") === "1";

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch(
          `/v1/gateway/public/checkout-sessions/${encodeURIComponent(sessionId)}${clientToken ? `?ct=${encodeURIComponent(clientToken)}` : ""}`,
          { credentials: "same-origin" },
        );
        const body = (await res.json()) as { data?: PublicSession; error?: { message: string } };
        if (!res.ok || !body.data) throw new Error(body.error?.message ?? "Checkout session unavailable.");
        if (!active) return;
        setSession(body.data);

        const authState = await api<AuthState>("/auth/session");
        if (!active) return;
        setAuth(authState);
        if (authState.customer) {
          const accts = await api<CoreAccount[]>("/core/accounts?ownerType=member&ownerId=" + encodeURIComponent(authState.customer.id));
          if (!active) return;
          const activeAccts = accts.filter((a) => a.status === "active");
          setAccounts(activeAccts);
          if (activeAccts[0]) setSelectedAccount(activeAccts[0].accountNumber);
        }
      } catch (e) {
        if (active) setError(e instanceof Error ? e.message : "Could not load checkout.");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [sessionId, clientToken]);

  const notifyAndRedirect = (status: string, targetUrl: string) => {
    if (isPopup && window.opener && session) {
      const targetOrigin = session.merchant.allowedEmbedOrigins[0] ?? new URL(targetUrl).origin;
      window.opener.postMessage({ type: "joebank:checkout", sessionId: session.id, status }, targetOrigin);
      window.close();
      return;
    }
    const url = new URL(targetUrl);
    url.searchParams.set("session_id", sessionId);
    url.searchParams.set("status", status);
    window.location.assign(url.href);
  };

  const handleAuthorize = async () => {
    if (!session || !auth?.csrf_token) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<{ status: string }>(`/gateway/checkout-sessions/${encodeURIComponent(session.id)}/authorize`, {
        body: { fundingAccountNumber: selectedAccount },
        csrf: auth.csrf_token,
      });
      setSession({ ...session, status: result.status });
      notifyAndRedirect(result.status, session.returnUrl);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Authorization failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleDecline = async () => {
    if (!session || !auth?.csrf_token) return;
    setBusy(true);
    setError("");
    try {
      await api(`/gateway/checkout-sessions/${encodeURIComponent(session.id)}/decline`, {
        body: {},
        csrf: auth.csrf_token,
      });
      setSession({ ...session, status: "declined" });
      notifyAndRedirect("declined", session.cancelUrl);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not decline checkout.");
    } finally {
      setBusy(false);
    }
  };

  const openPopup = () => {
    const popupUrl = `/checkout/${encodeURIComponent(sessionId)}${clientToken ? `?ct=${encodeURIComponent(clientToken)}&popup=1` : "?popup=1"}`;
    window.open(popupUrl, "joebank-checkout", "width=480,height=720,noopener=no");
  };

  if (loading) {
    return (
      <main className="card" style={{ maxWidth: 480, margin: "48px auto", padding: 24 }}>
        <p>Loading secure JoeBank checkout…</p>
      </main>
    );
  }

  if (error && !session) {
    return (
      <main className="card" style={{ maxWidth: 480, margin: "48px auto", padding: 24 }}>
        <AlertCircle size={24} />
        <h2>Checkout Unavailable</h2>
        <p>{error}</p>
      </main>
    );
  }

  if (!session) return null;

  return (
    <main className="card" style={{ maxWidth: 500, margin: embedded ? "8px auto" : "48px auto", padding: 24 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
        <ShieldCheck size={20} />
        <strong>JoeBank Checkout</strong>
        <span style={{ marginLeft: "auto", fontSize: 12, opacity: 0.75 }}>{session.merchant.displayName}</span>
      </div>

      <h1 style={{ fontSize: 22, margin: "0 0 6px" }}>{session.title}</h1>
      {session.description && <p style={{ margin: "0 0 12px", opacity: 0.85 }}>{session.description}</p>}

      {session.amountCents !== null && (
        <div style={{ fontSize: 28, fontWeight: 700, margin: "12px 0" }}>
          {money(session.amountCents)}
        </div>
      )}

      {session.lineItems.length > 0 && (
        <ul style={{ paddingLeft: 18, margin: "0 0 16px" }}>
          {session.lineItems.map((item, idx) => (
            <li key={idx}>
              {item.description ?? "Item"} × {item.quantity ?? 1}
              {item.unitAmountCents ? ` — ${money(item.unitAmountCents * (item.quantity ?? 1))}` : ""}
            </li>
          ))}
        </ul>
      )}

      {session.mandateTerms && (
        <div style={{ border: "1px solid currentColor", borderRadius: 8, padding: 12, marginBottom: 16, fontSize: 13 }}>
          <strong>Recurring Billing Authorization</strong>
          <p style={{ margin: "6px 0 0" }}>{session.mandateTerms.termsSummary}</p>
          <p style={{ margin: "4px 0 0", opacity: 0.8 }}>
            Max per charge: {money(session.mandateTerms.maxChargeCents)}
            {session.mandateTerms.periodCapCents ? ` · Period cap: ${money(session.mandateTerms.periodCapCents)}` : ""}
          </p>
        </div>
      )}

      {error && <p role="alert" style={{ color: "#b91c1c", marginBottom: 12 }}>{error}</p>}

      {session.status !== "open" ? (
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {session.status === "completed" || session.status === "processing" || session.status === "awaiting_capture" ? (
            <CheckCircle2 size={20} />
          ) : (
            <XCircle size={20} />
          )}
          <span>Status: <strong>{session.status}</strong></span>
        </div>
      ) : embedded ? (
        <button type="button" onClick={openPopup} style={{ width: "100%", padding: "12px 16px", cursor: "pointer" }}>
          Continue to JoeBank to Authorize
        </button>
      ) : !auth?.customer ? (
        <div>
          <p>Sign in to JoeBank to authorize this payment securely.</p>
          <a href="/v1/auth/login">Sign in with JoeAuth</a>
        </div>
      ) : (
        <div>
          <label htmlFor="funding-account" style={{ display: "block", marginBottom: 6 }}>Pay from account</label>
          <select
            id="funding-account"
            value={selectedAccount}
            onChange={(e) => setSelectedAccount(e.target.value)}
            style={{ width: "100%", padding: 10, marginBottom: 16 }}
          >
            {accounts.map((a) => (
              <option key={a.accountNumber} value={a.accountNumber}>
                {a.label} ({a.accountNumber}) — Available {money(a.availableCents)}
              </option>
            ))}
          </select>
          <div style={{ display: "flex", gap: 10 }}>
            <button type="button" disabled={busy || !selectedAccount} onClick={handleAuthorize} style={{ flex: 1, padding: "10px 14px", cursor: "pointer" }}>
              {busy ? "Authorizing…" : session.mode === "setup" ? "Authorize Agreement" : "Authorize Payment"}
            </button>
            <button type="button" disabled={busy} onClick={handleDecline} style={{ padding: "10px 14px", cursor: "pointer" }}>
              Decline
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
