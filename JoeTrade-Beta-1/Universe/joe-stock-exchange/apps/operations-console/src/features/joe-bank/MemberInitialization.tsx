import { useState } from "react";
import type { EconomyStatus } from "@joese/contracts";
import { EconomyDialog } from "../../../../shared/EconomyDialog";

type Member = NonNullable<EconomyStatus["openingMembers"]>[number];
export function MemberInitialization({ status, busy, error, onEnable, onInitialize }: {
  status: EconomyStatus;
  busy: boolean;
  error: string;
  onEnable: () => Promise<boolean>;
  onInitialize: (member: Member) => Promise<boolean>;
}) {
  const [review, setReview] = useState<Member | "enable" | null>(null);
  const enabled = status.policy?.rules.openingGrantsEnabled === true;
  const labels: Record<Member["state"], string> = {
    ready: "Ready for J$10,000", initialized: "Opening balance recorded",
    unlinked: "JoeAuth sign-in required", unavailable: "Account repair required",
    review_required: "Existing activity — review grant history",
  };
  return <section className="bank-panel">
    <h2>New member opening balances</h2>
    <p>After a member signs in through JoeAuth, initialize their personal account here with J$10,000. Each identity can receive one opening grant. This creates the member’s starting currency without reducing bank reserves.</p>
    {!enabled && <div className="bank-notice">
      <p>Opening grants are disabled in the current policy.</p>
      <button disabled={busy || !status.policy} onClick={() => setReview("enable")}>Enable J$10,000 opening grants</button>
    </div>}
    {!status.openingMembers?.length ? <p>No active member accounts found. New members appear after their first JoeAuth sign-in.</p> :
      <div className="member-initialization-list">{status.openingMembers.map(member => <div className="member-initialization-row" key={member.id}>
        <div><strong>{member.name}</strong><p>{labels[member.state]}</p></div>
        {member.state === "ready" && <button disabled={busy || !enabled} onClick={() => setReview(member)}>Initialize J$10,000</button>}
      </div>)}</div>}
    <p className="bank-note">Accounts with existing transactions need the opening-grant review under Bank policy configuration. They cannot receive a second starting balance here.</p>
    {review && <EconomyDialog title={review === "enable" ? "Enable opening grants" : "Initialize member account"} onClose={() => { if (!busy) setReview(null); }}>
      {review === "enable" ? <>
        <p>Approve a policy revision enabling once-only J$10,000 opening grants. The interest rate, lending budget and other policy settings stay as currently approved.</p>
        <p>Pending interest-rate operations and outstanding loan offers must be resolved first.</p>
      </> : <p>Assign J$10,000 to <strong>{review.name}</strong> using their verified JoeAuth identity. The server checks their full account history before issuing the grant.</p>}
      {error && <p className="bank-alert" role="alert">{error}</p>}
      <div className="bank-actions">
        <button disabled={busy} onClick={() => setReview(null)}>Cancel</button>
        <button disabled={busy} onClick={() => { void (async () => {
          const ok = review === "enable" ? await onEnable() : await onInitialize(review);
          if (ok) setReview(null);
        })(); }}>{busy ? "Saving…" : review === "enable" ? "Approve opening grants" : "Assign J$10,000 once"}</button>
      </div>
    </EconomyDialog>}
  </section>;
}
