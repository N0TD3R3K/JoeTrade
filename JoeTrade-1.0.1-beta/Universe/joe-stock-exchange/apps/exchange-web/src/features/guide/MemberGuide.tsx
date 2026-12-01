import { BookOpen, Landmark } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { bankSiteUrl, bankCompanyUrl, bankRulesUrl } from "../../../../../../shared/economy/links";

const chapters = [
  ["start", "1. Your account and navigation"],
  ["balances", "2. Cash, assets and bank debt"],
  ["transactions", "3. Transactions and private share offers"],
  ["stocks", "4. Stock and crypto trading"],
  ["going-public", "5. Going public and joint ventures"],
  ["company-income", "6. Using My Company"],
  ["payments", "7. Purchases, subscriptions and refunds"],
  ["circulation", "8. Income, tax and money circulation"],
  ["banking", "9. Bank reserves and the Joe Rate"],
  ["loans", "10. Loans and repayment"],
  ["deposits", "11. Demand and fixed deposits"],
  ["community", "12. News, Posts and Discussion"],
  ["help", "13. Receipts, mistakes and getting help"],
  ["rules", "14. Rules, policies and the V2 design"],
] as const;
function Chapter({ index, children }: { index: number; children: ReactNode }) {
  const [id, title] = chapters[index];
  return (
    <section className="guide-section" id={id} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{title}</h2>
      {children}
      <a className="guide-top-link" href="#contents">Back to contents</a>
    </section>
  );
}
function Table({ label, headings, rows }: { label: string; headings: string[]; rows: string[][] }) {
  return (
    <div className="guide-table-wrap" role="region" aria-label={label} tabIndex={0}>
      <table>
        <thead><tr>{headings.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
        <tbody>{rows.map(([name, ...cells]) => (
          <tr key={name}><th scope="row">{name}</th>{cells.map((cell, i) => <td key={i}>{cell}</td>)}</tr>
        ))}</tbody>
      </table>
    </div>
  );
}
export function MemberGuide() {
  useEffect(() => {
    const previousTitle = document.title;
    document.title = "JoeSE Member Guide v1.0.1-beta — Joe Universe";
    return () => { document.title = previousTitle; };
  }, []);
  return (
    <div className="guide-page">
      <a className="guide-skip" href="#guide-content">Skip to guide</a>
      <header className="guide-header">
        <a className="guide-brand" href="/" aria-label="JoeSE home">
          <span className="brand-gem">J</span><strong>JOESE</strong><span>Guide v1.0.1-beta</span>
        </a>
        <a className="guide-return" href="/account">Back to exchange</a>
      </header>
      <main className="guide-shell" id="guide-content">
        <div className="guide-hero">
          <span className="guide-kicker"><BookOpen size={18} aria-hidden="true" /> MEMBER HANDBOOK · v1.0.1-beta</span>
          <h1>Your place in<br />the Joe economy.</h1>
          <p>A practical guide to JoeSE, Joe Banking, company ownership and the J$ that connects them.</p>
          <div className="guide-simulation">
            <Landmark size={22} aria-hidden="true" />
            <p><strong>Everything here belongs to a fictional economy.</strong>
              J$ has no real-world value. You cannot buy it with real money or redeem it for outside money,
              goods, services, prizes or cryptocurrency. Company checkout is for fictional in-universe access.
            </p>
          </div>
        </div>
        <div className="guide-layout">
          <nav className="guide-contents" id="contents" aria-label="Guide contents">
            <h2>In this guide</h2>
            {chapters.map(([id, title]) => <a href={`#${id}`} key={id}>{title}</a>)}
            <p>Public and shareable. Reading this guide does not require signing in.</p>
          </nav>
          <div className="guide-article">
            <div className="guide-getting-started">
              <span className="guide-kicker">v1.0.1-beta · Updated December 1, 2026</span>
              <h2>One identity. One spendable balance.</h2>
              <p>JoeAuth identifies you. Joe Banking records your cash. JoeSE records your listings,
                holdings and trades. A purchase in either product uses the same available J$.</p>
              <p>This release includes member/company loans, funded deposits, private companies and public admission,
                minute limit-order trading, company payments, employee rosters and weekly wages, fixed subscriptions
                and scoped app permissions. A product can await operator activation; read its on-screen availability
                and exact accepted terms. General Discussion posting remains planned; listing comments and company Posts work now.</p>
            </div>

            <Chapter index={0}>
              <p>Sign in with JoeAuth. Every verified active JoeAuth identity can link a personal Banking account,
                including a staff member. Console roles and private company management are separate permissions;
                signing in never grants staff authority or repeats an opening grant.</p>
              <p>The intended starting balance is a once-only J$10,000 grant for a reviewed eligible
                member. The Console can initialize and assign it after checking any earlier grant. A new linked
                account can show zero until this operation is completed. Signing in again does not issue more money.</p>
              <Table label="Member navigation" headings={["Section", "What you can do"]} rows={[
                ["Account Overview", "Compare disposable cash, holdings, held money and debt. Open transactions and Inbox; manage payments, bank offers and employee agreements."],
                ["Stock Listings", "Search stocks and crypto, read profiles and charts, place orders and use + Add Listing."],
                ["News", "Read published Joe Wire articles and effective bank-rate bulletins."],
                ["Posts", "Read company updates. Eligible developers and settled shareholders can publish."],
                ["Discussion", "A planned place for general opinions. Posting is not enabled yet."],
                ["Joe Banking → My Company", "Company reports and management have moved to Banking. Ordinary market investments do not qualify."],
              ]} />
              <p>On smaller screens, open the menu for navigation. In Stock Listings, <strong>Browse listings</strong>
                opens the listing drawer and <strong>View portfolio</strong> opens your holdings panel.
                On a wide screen the portfolio is already visible. Your initials return to Account Overview.</p>
              <p>Open <strong>Guide</strong> to return here. Hover over a statistic's <strong>?</strong>
                button for an explanation; keyboard users can focus it, and touch users can tap it.
                Escape or a tap elsewhere dismisses the explanation.</p>
            </Chapter>

            <Chapter index={1}>
              <Table label="Balance definitions" headings={["Figure", "Meaning", "How you can use it"]} rows={[
                ["Disposable balance", "Shared bank transaction cash after active holds.", "Available for a new wire, payment, trade or confirmed founding contribution."],
                ["Held J$", "Cash reserved for pending outgoing wires or buy orders; still part of posted cash.", "It cannot fund another payment. An unfilled cancellation or declined wire releases the unused hold."],
                ["Asset value", "Reference value of ordinary stock and simulated crypto holdings.", "It becomes cash only when a sale actually settles with a buyer."],
                ["Frozen assets", "Reference value of frozen company shareholdings.", "Sell an exact quantity through a private offer accepted by a named member. The bank does not buy them back."],
                ["Bank loan debt", "Outstanding loan principal plus accrued interest already recorded.", "Repay from available transaction cash. An offer you have not accepted creates no debt."],
                ["Simulated net position", "Posted cash including held funds, plus ordinary and frozen assets, minus loan debt.", "A portfolio estimate; it is not a spendable balance or guaranteed sale price."],
              ]} />
              <div className="guide-example">
                <h3>Borrowing does not make you richer</h3>
                <p>If J$100 of loan cash arrives, both your cash and your debt increase by J$100.
                  Before interest, those changes cancel out in net position. Repaying principal reduces
                  both cash and debt. Paying interest reduces cash without adding an asset.</p>
              </div>
              <p>A displayed gain from a rising share price has not paid J$ into your bank. Company
                operating cash, locked founding capital, member holdings and bank reserves are separate
                figures. Adding them all together can count the same economic value more than once.</p>
            </Chapter>

            <Chapter index={2}>
              <h3>Send J$ to another member</h3>
              <ol className="guide-steps">
                <li>Open <strong>New transaction</strong> in JoeSE, or <strong>Transaction</strong> in Joe Banking.</li>
                <li>Enter the receiver's exact username or school email, an amount with at most two decimal places,
                  and a message explaining the transfer.</li>
                <li>Send it to the receiver's Inbox. Your cash is held immediately; the receiver has not been paid yet.</li>
                <li>The named receiver chooses <strong>Receive</strong> or <strong>Decline</strong>.
                  Receive transfers the cash; Decline releases the sender's hold.</li>
              </ol>
              <p>Use Banking → Transaction → Add recipient to save a member or company for later. Saved recipients
                keep a stable identity, so verify the current name, handle and account number before paying. Nicknames
                do not change who receives money.</p>
              <p>Pending wires can be canceled by their sender through Joe Banking. A completed wire
                cannot be canceled like an unaccepted one. There is no wire fee or automatic reversal. Apps can create separate requests that require native Banking confirmation. Agree a return transfer or ask an operator about a recorded mistake.</p>
              <h3>Sell frozen shares through a private offer</h3>
              <ol className="guide-steps">
                <li>Under <strong>Shareholdings</strong>, choose <strong>Offer</strong> for your company.</li>
                <li>Identify the buyer, enter an exact whole quantity of available frozen shares, and enter
                  the <strong>total asking price for the bundle</strong>, not a per-share price.</li>
                <li>Review the buyer's total debit and your net proceeds. Sending reserves the shares;
                  it does not credit you any sale cash.</li>
                <li>The named buyer reviews the offer in Inbox and accepts or declines. Acceptance
                  exchanges exactly those shares and the J$, with a 0.25% fee on each side.</li>
              </ol>
              <div className="guide-example">
                <h3>Example: 100 shares for J$1,000</h3>
                <p>The buyer pays J$1,002.50 and receives 100 frozen shares. The seller receives J$997.50.
                  The buyer does not receive J$1,000 in disposable cash. Unsold shares stay frozen.</p>
              </div>
              <p>A normal wire moves cash only; it does not transfer ownership. A private share offer
                already includes its payment, so sending a separate wire for the same purchase would
                pay twice. Pending offers do not make the buyer a shareholder. Free share gifts are
                not supported by the current form.</p>
            </Chapter>

            <Chapter index={3}>
              <p>Stocks are whole units of a fictional company. Read its profile, ownership, news and liquidity before ordering. JoeSE uses J$ with no external cash value. The 1.0.1-beta minute market becomes available after the operator completes the reviewed cutover; older quote history remains labeled legacy history.</p>
              <ol className="guide-steps"><li>Open Stock Listings and select a company. Choose Buy or Sell, whole shares, and your maximum buy price or minimum sell price per share.</li><li>Review cash including the separate 0.25% fee, or your unreserved shares. A buy reserves cash; a sell reserves existing shares. Neither is a trade yet.</li><li>The accepted order becomes eligible at the next minute boundary. Compatible eligible orders match by price, then acceptance order. Both sides receive one common execution price, normally the resting order's limit, within both limits.</li><li>A partial fill leaves only the unfilled quantity pending; price improvement and unused holds are released. Cancel an unfilled remainder from Account Overview. DAY orders expire at the New York session close.</li></ol>
              <p>Trading runs daily from 2 PM to 10 PM New York time, including the closing minute. There is no guaranteed buyer or seller. Repeated bids improve the displayed best bid only when people actually place higher funded bids. An order does not manufacture an owner, cash or volume.</p>
              <p>A stock's daily band is ±20% of its previous session close, rounded to whole cents. A settled trade at either boundary halts that listing for the rest of the session: all unfilled public orders are canceled and released, and private share sales pause. The first public session is exempt. The next session resets the band and halt. Crypto does not use this stock band.</p>
              <p>The last printed price changes only after a Banking-settled trade. A separate indicative estimate can move each minute with order depth, seeded small noise and eligible news; it is not cash, a promise or a trade. No-counterparty minutes create no fake volume. Candles show true open, high, low and close; hollow carried bars have zero trades. Choose 1D for minutes, 1W for hours, 1M or ALL for days; ALL can load older pages.</p>
              <h3>How the indicative estimate fluctuates</h3>
              <p>Buy/sell depth produces a smoothed demand signal. Eligible news adds a small sentiment signal, and
                a deterministic asset/minute seed supplies small noise. The noise term contributes at most ±0.02%
                per calculation and the combined indicated step is capped at ±0.15%, constrained near the last trade
                and any applicable daily band. With both bid and ask, the estimate also fits their spread; a crossed
                or incompatible book can show no estimate. An empty book derives a fresh hint from the current minute
                and price anchor. Retrying the same minute uses the same noise. None of this changes submitted limits,
                creates a buyer, changes the official trade price or adds volume. A daily halt freezes the estimate too.</p>
              <p>A stock closing below J$1 on three consecutive sessions is delisted. Founding costs and purchase prices are not automatically refunded.</p>
            </Chapter>

            <Chapter index={4}>
              <h3>Turn an existing private company into a public listing</h3>
              <ol className="guide-steps"><li>Create and operate your company in Joe Banking → My Company. Customers use its receiving number, @handle or payment link.</li><li>The founder opens Going public after discussing the terms with any other managers. Total company cash must be at least J$5,000, with at least J$1,000 uncommitted and available.</li><li>Choose a unique three-letter ticker, total post-offer shares, public shares and initial price. Public shares must be at least 50% of all shares. Their offered value must be at least J$2,500 and at least that fraction of the pre-lock company cash. Initial price is at least J$5 per share.</li><li>Review and confirm the exact terms. Exactly J$1,000 moves from company operating cash into locked capital, regardless of how much company cash exists. Cancel an unclaimed admission to return this lock once; a claimed publication is reconciled between Banking and JoeSE.</li><li>The exchange publishes a finite primary ask. Buyers pay the company, less its selling fee; their cash is transferred, not created. The retained founder shares remain frozen assets. Receiving accounts, services, subscriptions and loans keep their identities.</li></ol>
              <div className="guide-example"><h3>A J$5,000 company</h3><p>With 1,000 total shares and 500 offered at J$5, the company locks J$1,000 and retains J$4,000 operating cash before sales. Its finite 500-share primary offer is worth J$2,500. Each actual purchase adds net proceeds to company cash. Unsold shares do not count as revenue.</p></div>
              <p>After all primary shares sell, later trading still needs a willing seller and buyer. A resale pays the selling member, not the company. Unsold primary shares can reopen next session at the original price only when that price fits the day's band; there is no endless issuer refill.</p>
              <h3>Joint ventures</h3><p>Agree roles, ownership, contribution and fees in advance. A cash wire or customer payment does not assign shares or management access. Private frozen-share offers transfer only the specified existing shares and their agreed bundled payment. A public market investor sees public information; investing does not grant private My Company statistics or app permissions. A sale pays the seller and does not unlock the company's capital into personal cash.</p>
            </Chapter>

            <Chapter index={5}>
              <p><a href={bankCompanyUrl(window.location.hostname)}>Open My Company in Joe Banking</a>.
                It is no longer a JoeSE navigation section. The old JoeSE /company address links to the new home.
                Your JoeAuth identity and existing company ownership remain the same; Posts stay in JoeSE.</p>
              <h3>Private companies without a stock listing</h3>
              <p>In Banking → My Company, open <strong>Create a private company</strong>, enter a distinct
                company name, public @handle and service description, and confirm. The company starts
                with its own zero-balance operating account and JBC receiving number. Creating it does
                not issue shares, reserve founding capital, create J$ or add a JoeSE listing. Private
                company reports and receipts are available only to its authorized managers.</p>
              <p>Copy the receiving number for customers, or create a fixed-price service payment link
                with delivery and refund terms and an optional expiry. A customer can find the company
                by name or @handle, enter its JBC number, or open the link. Opening a link never charges
                anyone. The member signs in, reviews the exact company, account, price and terms, then
                confirms a one-time payment. A reusable link needs a new confirmation for each purchase;
                it is not a subscription. Disable an old link when the service is no longer offered.</p>
              <p>The private owner can use <strong>Add personal operating funds</strong> to move existing
                personal cash into company cash. This is a contribution, not a sale, wage, share purchase
                or right to withdraw company funds. Company cash can fund genuine work and invoices through
                their existing approved workflows. Private companies do not have market capitalization,
                publicly traded shares or the JoeSE acquisition workflow. Becoming a listed company later
                uses the founder's Going public wizard described above, preserving the same company account,
                receiving number and obligations. Creating a private account alone does not create a listing.</p>
              <p><strong>Listed-company reports are for companies you established or own frozen company shares in.</strong>
                Ordinary stock-market purchases remain visible in Account Overview and Stock Listings;
                they do not unlock My Company statistics or private bank reports. A pending private
                offer also gives no access until its shares settle.</p>
              <p>Select a company to see market capitalization, weekly price change, service revenue,
                refunds, employee payouts, operating cash, locked founding capital and the shareholder table.
                The ? buttons explain each figure. A missing earlier weekly price is shown as unavailable.</p>
              <p>Market capitalization uses all outstanding ordinary and frozen shares at the reference price,
                including issuer inventory when present. The table shows member share quantities and their
                proportion of all outstanding shares. This is separate from the company's bank cash.</p>
              <h3>What the founder or registered manager can do</h3>
              <ol className="guide-steps">
                <li>Initialize company banking if needed. This identifies its operating account and proven
                  locked founding capital; it does not unlock or spend that capital.</li>
                <li>Request approval for a company service and its JoeAuth app. After operator approval,
                  create an exact-price purchase or recurring plan.</li>
                <li>Manage service plans, inspect payment receipts, and issue or retry a full service refund.</li>
                <li>Manage employee revenue-sharing agreements or fixed weekly employee wages, inspect receipts,
                  and send company-funded income or company-to-company payments.</li>
              </ol>
              <p>Other frozen shareholders can read aggregate reports and share quantities. They do
                not receive another manager's customer receipts, employee records or payment controls.
                Shares alone do not grant a staff role, an automatic dividend or access to project code.</p>
              <p>Service revenue adds company operating cash. Employee payments and refunds reduce it.
                Retained revenue stays with the company; it does not directly rewrite the stock price
                or become every shareholder's personal spendable cash.</p>
              <p><strong>Operating cash is a posted balance; available company spending deducts outstanding commitments.</strong>
                Approved pending refunds protect incoming cash against new discretionary payroll.
                An underfunded refund remains owed and is not marked paid. A temporarily unavailable employee's
                allocation is preserved for review rather than reassigned to coworkers.</p>
              <h3>Employee roster and fixed weekly wages</h3>
              <ol className="guide-steps"><li>In My Company → Employees, wages &amp; company payments, the owner enters an employee's Banking username or ID and their exact weekly wage.</li><li>The employee opens Banking → Inbox, reviews the company and amount, and chooses Accept exact weekly wage or Decline. An invitation alone pays nothing.</li><li>The first agreed payment falls after seven New York calendar days. The roster shows each employee, wage, status, due date and total active weekly cost. Payment receipts identify each paid period.</li><li>The automatic payer uses only uncommitted company cash. Insufficient funds or restrictions leave the wage overdue for retry; neither the bank reserve nor the manager's wallet is charged.</li><li>End a schedule to stop future weeks. The current full agreed week remains payable. For a new wage, end the old terms and make a fresh offer for acceptance; replacement starts after the old final covered week.</li></ol>
              <p>Fixed weekly wages and the employee revenue-sharing pool are different agreements. They can both
                produce payments if you intentionally set up both; a fixed wage is not deducted from the revenue pool
                automatically. Owner/manager compensation still uses independently reviewed work agreements. No share
                purchase automatically makes its buyer an employee or grants an automatic dividend.</p>
              <h3>Company payments and one-time member income</h3>
              <p>Use the company payment form to search another company by name, @handle or receiving account number,
                select its exact account, enter the amount and service or sponsorship purpose, then confirm. This
                debits company cash and credits the receiving company's account. You can also pay a named ordinary
                member or employee one-time work income. Owner/manager self-pay uses the separate reviewed process.</p>
              <p>A direct company payment does not mark an existing invoice paid. Use the invoice's Pay control when
                paying an accepted invoice. Keep the receipt and reference; posted direct transfers cannot simply
                be canceled. A correction requires a separately authorized return payment or the relevant refund workflow.</p>
              <h3>Fixed work, company contracts and acquisitions</h3>
              <p>Company operations has Work agreements, Contracts &amp; invoices, and Ownership &amp; acquisition tabs.
                New actions stay unavailable until the relevant approved policy becomes effective. Existing company
                accounts and old locked capital do not change when the software is updated.</p>
              <ol className="guide-steps"><li>For fixed work, describe a real deliverable, employee, dates, amount and funding source.
                An independent reviewer checks it; the named employee accepts the exact offer in Banking → Notices &amp; Agreements.
                The accepted amount protects company cash. Pay completed work with evidence; a blocked payment remains owed.</li>
                <li>For B2B work, both companies accept the same contract. Choose one-time, agreed milestones, or current-period
                subscriptions. The seller invoices delivered work; the buyer accepts and pays from company cash.
                Related-party contracts require independent approval. Full refunds return to the original buyer company.</li>
                <li>For a whole-company sale, an authorized manager quotes an external buyer. Every actual owner and the buyer
                must consent before payment. The baseline price is K + 0.5C, not an additional bank payout.
                Company C, K and obligations remain with the company. Changed cash, ownership, liabilities or policy requires a fresh quote.</li></ol>
              <p>When V2 standard formation is effective, the consent screen identifies the J$5,000 contribution:
                J$1,000 locked capital and J$4,000 company operating cash. Before that approval, the displayed existing funding
                terms continue. Unsupported formation amounts and legacy capital conversions remain blocked.</p>
            </Chapter>

            <Chapter index={6}>
              <h3>Pay a company by name, receiving number or link</h3>
              <p>Another JoeAuth service may ask for your permission to read specific Banking data or
                prepare a payment request. A delegated request opens a fixed checkout in Banking; it
                cannot debit your balance itself. Sign in as the intended member, check the source app,
                company, amount and purpose, and confirm only a request you recognize. Review or revoke
                service grants in your JoeAuth account. A service grant does not give staff powers or
                replace confirmation of a payment.</p>
              <ol className="guide-steps"><li>Open Banking → Transaction. Choose <strong>Pay a company or Joe Banking</strong>.
                Search its company name or @handle, or enter the full JBC receiving account number, then select
                the correct result. A company's payment link opens the same review flow with its fixed price.</li>
                <li>For a direct payment, enter the agreed amount, service purpose and optional order reference.
                Review the recipient name and receiving number carefully. Company payments post immediately;
                they do not use the receiver-approved member wire inbox.</li>
                <li>Confirm the exact terms and keep your receipt. The member's cash decreases and company cash
                increases by the same amount. Actual service purchases are company revenue; owner contributions are not.</li></ol>
              <p>Managers can issue a full original-payer refund from My Company → Direct payment receipts.
                A shortage or restriction leaves the refund pending and protects the obligation. It does not
                mint replacement cash, change the recipient or claw back another member's earned wages.</p>
              <h3>Fallback payments directly to Joe Banking</h3>
              <p>In Banking → Transaction, choose <strong>Pay Joe Banking</strong>, or enter its JBB receiving
                number. Include the original loan, bill or support reference and keep the receipt. The bank
                receives and reserves the cash for staff review. This does <strong>not</strong> automatically
                repay a loan, settle tax, activate a subscription or stop a debt's normal schedule. Ask the
                operator to reconcile the receipt before also paying through the regular product. Console →
                Joe Bank lets staff record a review note or refund the original payer. A note alone does not
                mark debt paid or release the reserved cash. Product-specific allocation remains a separate workflow.</p>
              <h3>Authorize a company payment</h3>
              <ol className="guide-steps">
                <li>Follow the service's checkout link to its Joe Banking confirmation page. A request can ask you to sign in first.</li>
                <li>Read the named company, item, exact amount and terms. A recurring plan also shows its interval.</li>
                <li>Check the consent box and choose the displayed Confirm payment or Authorize control. A link alone cannot debit your J$.</li>
                <li>Keep the payment receipt/reference. Your cash and the company's funded revenue update after posting.</li>
              </ol>
              <p>Purchase means one payment. Subscription means an initial payment followed by the
                recurring amount you accepted. A newly created plan does not silently replace your accepted price.</p>
              <h3>Renewal, cancellation and failed payment</h3>
              <p>Recurring dates follow the New York time of your consent and the plan's calendar-day interval.
                Daylight-saving changes can make a calendar day 23 or 25 hours. Check the displayed next charge.</p>
              <p>Manage subscriptions in Account Overview, or in Joe Banking under Loans &amp; service payments.
                <strong>Cancel future charges</strong> prevents later renewals; it does not automatically refund
                an earlier payment. A renewal already posted before cancellation remains a completed payment.</p>
              <p>An unfunded renewal becomes <strong>past due</strong>. The system does not stack automatic
                charges for every missed interval. Add available cash and explicitly choose Retry payment,
                or cancel future charges. An active plan cannot be charged early with that retry button.</p>
              <h3>Refunds and service access</h3>
              <p>Ask the company manager about a mistaken service payment. The current refund is a full,
                linked refund funded from company operating cash. If the company cannot fund it, the
                refund remains pending; that status does not mean J$ has arrived. Partial refunds are not available.</p>
              <p>A payment receipt records the payment. The service also needs to recognize its approved
                receipt before granting access. If a paid service is still unavailable, keep the receipt
                and contact its manager rather than making a second purchase to try again.</p>
            </Chapter>

            <Chapter index={7}>
              <p>Company managers can authorize selected JoeAuth app permissions in My Company, with expiry and optional payment ceilings. Revoke there immediately if access is no longer needed. Apps cannot grant themselves management access or debit arbitrary personal accounts. If a fixed subscription price changes, old renewals stop, paid service remains valid, and the replacement needs fresh customer consent. Review the Banking Inbox notice and new offer.</p>
              <h3>Ways J$ moves through the system</h3>
              <Table label="Money circulation" headings={["Activity", "Where the cash goes"]} rows={[
                ["Reviewed opening grant", "Once-only opening cash is issued to an eligible new member. Existing grants must be reconciled."],
                ["Accepted bank loan", "Existing bank reserve cash moves to the borrower, with matching debt. Principal is not income."],
                ["Member trade or wire", "Existing cash moves between accounts. It does not issue a new opening grant."],
                ["Service purchase", "Member cash becomes company operating revenue."],
                ["Employee payroll", "Funded company operating cash moves to consenting employees."],
                ["Tax or loan repayment", "Paid cash returns to the bank reserve. Only the interest portion of loan repayment is bank interest income."],
                ["Redistribution", "An approved, actually funded bank distribution returns cash to eligible members."],
              ]} />
              <h3>Employees earn revenue payments</h3>
              <p>A manager chooses the fraction of net service revenue assigned to employees and each
                employee's share of that pool. Each employee must accept the displayed agreement.
                Accepted allocation weights must total 100% before payroll. Being a founder or shareholder
                does not automatically make someone an employee.</p>
              <p>Payroll uses a closed New York week and funded company operating cash. It cannot spend
                held member cash or locked founding capital. Underfunded payroll needs funding and retry;
                expected wages are not spendable cash until actually posted.</p>
              <h3>Why rising prices do not print money</h3>
              <p>Primary share buyers pay the company; resales pay another member; fees move into exchange clearing.
                Buying an asset transfers existing J$, rather than turning every J$ into a share or creating new currency.
                Capital locks and savings reduce disposable cash but remain recorded money in separate accounts. Bank
                interest, wages and loans transfer existing funded cash. New currency comes only from an authorized
                issuance such as an opening grant or reserve capitalization, not from a price chart. Cash can become
                concentrated or unavailable, so liquidity and funded spending matter even when valuations rise.</p>
              <h3>Weekly income tax</h3>
              <p>A New York week starts Monday at midnight. Taxable income includes posted wages,
                posted deposit interest, and net realized stock,
                crypto and frozen-share gains after exact costs and fees. Trading losses offset
                that week's trading gains, not wages.</p>
              <p>Wires, loan principal, opening grants, redistribution and unrealized price changes
                are excluded. A share sale's entire proceeds are not its taxable gain.</p>
              <Table label="Weekly tax brackets" headings={["Taxable weekly income", "Rate on the whole amount"]} rows={[
                ["J$0–J$500", "0%"], ["Over J$500–J$2,000", "2%"],
                ["Over J$2,000–J$3,500", "3%"], ["Over J$3,500–J$5,000", "5%"],
                ["Over J$5,000", "10%"],
              ]} />
              <div className="guide-example"><h3>A whole-income bracket</h3>
                <p>J$1,000 of wages plus J$600 of net realized gains is J$1,600 taxable income.
                  The 2% bracket gives J$32 tax. These are whole-income brackets, so crossing a threshold
                  changes the rate for the full amount.</p>
              </div>
              <p>Read statements in Account Overview. Unknown historical costs hold an assessment for
                review. Collection uses available cash; it leaves unpaid amounts outstanding instead
                of spending held cash or forcing asset sales. Later evidence requires a reviewed
                correction; excess collected tax can be refunded.</p>
              <h3>Redistribution is conditional</h3>
              <p>Only an approved budget, actually received taxes and loan interest, reviewed eligible
                members, and sufficient reserve headroom can fund redistribution. Pending refunds must
                be covered first. It is an equal funded payment, not a guaranteed recurring allowance.</p>
            </Chapter>

            <Chapter index={8}>
              <p><a href={bankSiteUrl(window.location.hostname)}>Open Joe Banking</a> to see Account Balance,
                Transaction, Interest Rate, Deposits, Loans and Inbox. The same identity link and
                available balance connect it to JoeSE.</p>
              <p>The 1.0.1-beta capital target is J$500,000 after an explicit capitalization event, with J$450,000 protected from new lending. The Console distinguishes actual reserve cash, protected interest commitments and remaining member/company credit pools.
                This reserve is separate from member balances and company capital. Loan payments can
                return cash to it; unpaid interest and market-valued shares are not reserve cash.</p>
              <h3>Reading the weekly Joe Rate</h3>
              <p>The Joe Rate is quoted <strong>per week</strong>, not per year, and stays between
                0.300% and 2.000%. Check Banking → Interest Rate for the current approved value and history.
                A rate adjustment is a change of 0.005–0.200 percentage points in 0.005 steps,
                with at most two effective adjustments in a New York week.</p>
              <p>For example, moving from 1.000% to 0.995% is a decrease of 0.005 percentage points.
                A future operation can be canceled before execution. A change affects demand deposit interest prospectively and any legacy variable loan
                under its existing terms; new fixed loans and fixed deposits keep their accepted rates. It does not automatically
                credit interest to member transaction cash.</p>
              <p>Effective changes create a published bulletin. After market cutover, a cut adds a mild positive indicative signal
                and an increase adds a mild negative indicative signal. Neither creates a settled trade. Crypto is
                excluded from this particular signal. Price caps and other inputs still apply; a
                bulletin does not promise that every affected stock will move in that direction.</p>
              <p>The console's daily snapshot is due at New York noon. A late capture shows when it
                actually occurred. A provisional snapshot has not verified the shared cutoff; a
                reconciled snapshot has. Daily observations are not a live second-by-second total.
                Average assets are a monitoring figure, not a rule forcing everyone to hold J$10,000.</p>
            </Chapter>

            <Chapter index={9}>
              <p>After the bank activates the selected 1.0.1-beta rules, open Joe Banking → Loans. Existing accepted legacy loans retain their own displayed terms. A company application and repayment use the company account; its manager is not personally charged.</p>
              <ol className="guide-steps"><li>Select yourself or a company you manage. Explain the purpose and repayment plan, choose two or four weeks, and request J$100–1,000 personally or J$1,000–30,000 for a company.</li><li>The bank reviews the request and can issue a funded offer, decline it or withdraw it. An offer reserves capacity for 48 hours but creates no borrower cash or debt.</li><li>Read the immutable principal, quoted fixed weekly rate, installment schedule and grace/fee terms. Accept with consent before expiry to receive reserve cash and matching debt, or decline.</li><li>Pay from disposable cash with the repayment control. A repayment covers accrued interest first, principal second and assessed fees last. Weekly principal installments remain due until paid; full early repayment reduces later interest.</li></ol>
              <p>Bank capital is J$500,000 after explicit capitalization; J$450,000 plus protected obligations is unavailable to new lending. Outstanding principal and reserved offers share a J$50,000 credit ceiling: J$20,000 for members and J$30,000 for companies. Unused company allocation is not reassigned to personal borrowers. Lack of capacity means waiting or declining the offer, not issuing extra currency or using protected deposits.</p>
              <p>Interest is simple on outstanding principal, prorated by elapsed time, with fractional cents carried. The accepted fixed weekly rate remains unchanged if the public rate later changes. Loans do not move stock prices. Cash and debt rise together at disbursement; principal is not income.</p>
              <div className="guide-example"><h3>Interest example</h3><p>At 1.000% weekly, J$100 principal accrues J$1 over a full week. A J$20 repayment covers that J$1 interest and J$19 principal, leaving J$81 principal.</p></div>
              <p>A due installment starts a fee-free 24-hour reminder. After that, the loan receives at most one fee of 1% of scheduled principal still overdue at the first unpaid grace cutoff, capped at J$10 for the entire loan. Later missed installments do not create more fees. Simple contractual interest continues on outstanding principal. There are no automatic personal debits for company debt or forced share sales. Contact the bank early with the loan reference if you cannot pay.</p>
            </Chapter>

            <Chapter index={10}>
              <p>Joe Banking → Deposits shows funded demand and fixed programs after activation. Review the exact quote and consent before opening. Principal moves from disposable cash to a protected savings account, stays part of currency in circulation and is not loaned onward.</p>
              <p>Demand savings follow the public weekly Joe Rate at its actual effective times. You can top up, withdraw part or close. Accrued fractional cents carry between checkpoints. Interest is credited weekly, and only credited interest is capitalized. Funding for each next period must be reserved; if renewal cannot be funded, principal and earned funded interest return to disposable cash without a fee. A delayed due rollover can temporarily require waiting for the worker before a top-up or partial withdrawal.</p>
              <Table label="Fixed savings terms" headings={["Term", "Fixed weekly rate", "Full-term simple interest"]} rows={[["2 weeks","1.000%","2%"],["4 weeks","1.500%","6%"],["8 weeks","2.250%","18%"]]}/>
              <p>A fixed deposit keeps its accepted weekly rate and pays principal plus simple interest at maturity. Early closure returns all principal and the lower of accrued fixed interest and the demand-rate interest earned over the same time. There is no principal penalty. Demand rates can later exceed the two- or four-week fixed rate, so choosing a fixed program can mean earning less than a floating program.</p>
              <p>The bank protects the maximum promised interest from free reserve before accepting a position; it does not print interest or spend protected principal. If this commitment cannot be funded, opening or topping up is rejected before any principal moves. Keep the contract and receipt; a normal wire to the bank does not open a deposit.</p>
            </Chapter>

            <Chapter index={11}>
              <h3>News: published information</h3>
              <p>News contains published console articles and effective bank-rate bulletins. Read the
                affected tickers, direction, severity and effective time. Scheduled or canceled rate
                operations are not reported as completed changes; internal operator notes stay private.</p>
              <h3>Posts: company updates</h3>
              <p>All members can read published Posts. A current developer or holder of settled
                ordinary stock or frozen company shares can publish about that specific company.
                Ordinary stock still gives this publishing permission even though it does not unlock
                My Company reports. Crypto and pending share offers do not qualify.</p>
              <ol className="guide-steps">
                <li>Open Posts and choose one of your eligible companies.</li>
                <li>Enter a plain-text title and progress update, then Publish update.</li>
                <li>Withdraw your post to hide it, or Delete post to remove its stored title and body.
                  You retain removal access to your own post even after selling the shares.</li>
              </ol>
              <p>Console operators can moderate posts. Deletion keeps an audit record of the action,
                not a copy of the deleted text. Check your wording before publishing and use removal
                controls carefully; the current interface has no restore action.</p>
              <h3>Discussion: planned, with listing comments available</h3>
              <p>The Discussion destination is reserved for all members' opinions, but its posting,
                threading and moderation rules have not been implemented. For the current listing-specific
                conversation, open Stock Listings → News &amp; discussion → Comments. Comments are separate
                from company Posts and can be moderated by operators.</p>
              <p>Keep updates accurate and respectful. Do not post passwords, identity tokens, private
                account information or someone else's personal details.</p>
            </Chapter>

            <Chapter index={12}>
              <h3>Check the state before trying again</h3>
              <p>Pending wire means reserved cash awaiting the receiver. Open order means the unfilled
                portion is still waiting. Past-due subscription means its renewal was not paid. Pending
                refund means the company has not yet returned the cash. A temporary settlement outage
                can require recovery even after one part completed.</p>
              <p>If an action times out, check Inbox, your holdings, Banking activity and the receipt
                first. Repeatedly creating a new transaction or checkout can create a second intended
                payment. Keep the reference, member, ticker/service, amount and approximate time and
                contact an operator when the outcome remains unclear.</p>
              <h3>Your private notices, bills and appeals</h3>
              <p>Banking → Notices &amp; Agreements contains work offers, acquisition consent requests, your reports and
                cases concerning you or a company you manage. Acknowledge receipt of an allegation notice, read its evidence
                summary and submit your response. The supported procedure allows three full days to respond. A decision needs
                separate delivery; its seven-day appeal window appears in the case. A timely appeal stays contested punitive
                enforcement for independent review. Late evidence can justify an extension request.</p>
              <p>Banking → Tax Bills keeps weekly taxes separate from financial penalty items and restitution. A bill identifies
                its responsible party, case, article and rule version. A company fine is not automatically your personal debt.
                Insufficient cash leaves an unpaid balance; it does not force a loan, create a negative wallet or automatically sell shares.
                An overturned collection creates an attributed correction claim. Restitution returns a proven loss to its original victim.</p>
              <p>A temporary restriction has a scope and expiry in the case notice. Founding K has no punitive countdown.
                Legitimate existing wages, invoices, refunds or repayments may need a specific, independently approved payment
                exception. Restrictions do not erase your right to answer or appeal. Private case details and payroll are not public Posts.</p>
              <p>Banking → Assistance shows reviewed funded benefits. The proposed UBI and fiscal percentages are not automatic
                entitlements. Even an approved UBI promise needs funding for all promised weeks before it can be accepted.</p>
              <h3>Who can help?</h3>
              <p>Ask the receiver about a pending wire, the company manager about a service purchase
                or refund, and a bank/exchange operator about account access, settlements, tax evidence
                or loan terms. A guide explanation does not replace the exact terms shown on an offer.</p>
              <h3>Reading a recovering market</h3>
              <p>A minute can take longer when a prior batch is still settling. Market updating or recovering means
                a completed Banking payment may still need its share receipt reconciled. Keep the original reference;
                do not send a second payment or try to force an order through. A disabled listing's committed trades
                finish recovery, while its unfilled orders are canceled and unused holds released.</p>
            </Chapter>
            <Chapter index={13}>
              <p><a href={bankRulesUrl(window.location.hostname)}>Read Rules &amp; Policies in Joe Banking</a>.
                This public reader includes the complete JUTL V2, JUEP and Operational Regulations review drafts without requiring sign-in.</p>
              <p>JUTL defines offenses, sanctions and procedural rights. JUEP defines economic policy.
                Operational Regulations explain how those higher rules are carried out. The public reader includes complete
                review drafts for all three layers, plus the exact published versions, authority and effective dates when available.</p>
              <p><strong>V2 remains a draft.</strong> No fine, punitive freeze, UBI, new issuance or
                capital conversion is activated by this software update. A formally approved and published version needs an effective date
                before its affected new actions can run. You can submit good-faith reports through Banking → Notices &amp; Agreements.</p>
              <p>Founding capital, ordinary order holds and punitive asset freezing serve different
                purposes. A report or automated alert does not establish guilt, and temporary
                restrictions must have an authorized scope and expiry. The draft explains notice,
                independent review, privacy, correction and appeal safeguards.</p>
            </Chapter>
            <footer className="guide-footer">
              <p>Ready to continue? Use your own Account Overview and Inbox to check every cash or ownership change.</p>
              <a className="guide-return" href="/account">Open Account Overview</a>
            </footer>
          </div>
        </div>
      </main>
    </div>
  );
}
