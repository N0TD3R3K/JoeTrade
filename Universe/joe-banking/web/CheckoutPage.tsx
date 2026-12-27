import { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, ShieldCheck, XCircle } from "lucide-react";
import { api, money, type AuthState } from "./api";

interface PublicSession {
  id: string;
  mode: "payment" | "setup" | "payment_with_mandate";
  amountCents: number | null;
  currency: string;
  title: string;
  description: string;
  lineItems: Array<{
    description?: string;
    quantity?: number;
    unitAmountCents?: number;
  }>;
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

export function CheckoutPage({
  sessionId,
  embedded = false,
}: {
  sessionId: string;
  embedded?: boolean;
}) {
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
        const body = (await res.json()) as {
          data?: PublicSession;
          error?: { message: string };
        };
        if (!res.ok || !body.data) {
          throw new Error(
            body.error?.message ?? "Checkout session unavailable.",
          );
        }
        if (!active) return;
        setSession(body.data);

        const authState = await api<AuthState>("/auth/session");
        if (!active) return;
        setAuth(authState);
        if (authState.customer) {
          const accts = await api<CoreAccount[]>(
            "/core/accounts?ownerType=member&ownerId=" +
              encodeURIComponent(authState.customer.id),
          );
          if (!active) return;
          const activeAccts = accts.filter((a) => a.status === "active");
          setAccounts(activeAccts);
          if (activeAccts[0]) setSelectedAccount(activeAccts[0].accountNumber);
        }
      } catch (e) {
        if (active) {
          setError(e instanceof Error ? e.message : "Could not load checkout.");
        }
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
      const targetOrigin =
        session.merchant.allowedEmbedOrigins[0] ?? new URL(targetUrl).origin;
      window.opener.postMessage(
        { type: "joebank:checkout", sessionId: session.id, status },
        targetOrigin,
      );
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
      const result = await api<{ status: string }>(
        `/gateway/checkout-sessions/${encodeURIComponent(session.id)}/authorize`,
        {
          body: { fundingAccountNumber: selectedAccount },
          csrf: auth.csrf_token,
        },
      );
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
      await api(
        `/gateway/checkout-sessions/${encodeURIComponent(session.id)}/decline`,
        { body: {}, csrf: auth.csrf_token },
      );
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
    window.open(
      popupUrl,
      "joebank-checkout",
      "width=480,height=720,noopener=no",
    );
  };

  const shellClass = `checkout-shell${embedded ? " is-embedded" : ""}`;

  if (loading) {
    return (
      <main className={shellClass}>
        <div className="checkout-sheet">
          <p>Loading secure JoeBank checkout…</p>
        </div>
      </main>
    );
  }

  if (error && !session) {
    return (
      <main className={shellClass}>
        <div className="checkout-sheet">
          <div className="checkout-status is-error">
            <AlertCircle size={20} />
            <strong>Checkout Unavailable</strong>
          </div>
          <p>{error}</p>
        </div>
      </main>
    );
  }

  if (!session) return null;

  const isSuccess =
    session.status === "completed" ||
    session.status === "processing" ||
    session.status === "awaiting_capture";

  return (
    <main className={shellClass}>
      <div className="checkout-sheet">
        <header className="checkout-header">
          <ShieldCheck size={20} />
          <strong>JoeBank Checkout</strong>
          <span className="checkout-merchant">
            {session.merchant.displayName}
          </span>
        </header>

        <h1 className="checkout-title">{session.title}</h1>
        {session.description && (
          <p className="checkout-desc">{session.description}</p>
        )}

        {session.amountCents !== null && (
          <div className="checkout-amount">{money(session.amountCents)}</div>
        )}

        {session.lineItems.length > 0 && (
          <ul className="checkout-lines">
            {session.lineItems.map((item, idx) => (
              <li className="checkout-line" key={idx}>
                <span>
                  {item.description ?? "Item"} × {item.quantity ?? 1}
                </span>
                <span>
                  {item.unitAmountCents
                    ? money(item.unitAmountCents * (item.quantity ?? 1))
                    : "—"}
                </span>
              </li>
            ))}
          </ul>
        )}

        {session.mandateTerms && (
          <div className="checkout-mandate">
            <strong>Recurring Billing Authorization</strong>
            <p>{session.mandateTerms.termsSummary}</p>
            <p>
              Max per charge: {money(session.mandateTerms.maxChargeCents)}
              {session.mandateTerms.periodCapCents
                ? ` · Period cap: ${money(session.mandateTerms.periodCapCents)}`
                : ""}
            </p>
          </div>
        )}

        {error && (
          <p role="alert" className="gateway-error">
            {error}
          </p>
        )}

        {session.status !== "open" ? (
          <div
            className={`checkout-status ${isSuccess ? "is-success" : "is-error"}`}
          >
            {isSuccess ? <CheckCircle2 size={20} /> : <XCircle size={20} />}
            <span>
              Status: <strong>{session.status.replaceAll("_", " ")}</strong>
            </span>
          </div>
        ) : embedded ? (
          <button
            type="button"
            className="btn-primary"
            onClick={openPopup}
          >
            Continue to JoeBank to Authorize
          </button>
        ) : !auth?.customer ? (
          <div className="checkout-field">
            <p>Sign in to JoeBank to authorize this payment securely.</p>
            <a href="/v1/auth/login" className="btn-primary">
              Sign in with JoeAuth
            </a>
          </div>
        ) : (
          <>
            <label htmlFor="funding-account" className="checkout-field">
              Pay from account
              <select
                id="funding-account"
                value={selectedAccount}
                onChange={(e) => setSelectedAccount(e.target.value)}
              >
                {accounts.map((a) => (
                  <option key={a.accountNumber} value={a.accountNumber}>
                    {a.label} ({a.accountNumber}) — Available{" "}
                    {money(a.availableCents)}
                  </option>
                ))}
              </select>
            </label>
            <div className="checkout-actions">
              <button
                type="button"
                className="btn-primary"
                disabled={busy || !selectedAccount}
                onClick={handleAuthorize}
              >
                {busy
                  ? "Authorizing…"
                  : session.mode === "setup"
                    ? "Authorize Agreement"
                    : "Authorize Payment"}
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={handleDecline}
              >
                Decline
              </button>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
