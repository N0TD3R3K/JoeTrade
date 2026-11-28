import { draftRules } from "../../../../../../shared/governance/registry";
import { bankCompanyUrl, bankRulesUrl } from "../../../../../../shared/economy/links";
export function BlueprintReadiness() {
  return <section className="bank-panel">
    <h2>V2 development & rule status</h2>
    <p>My Company now lives in Joe Banking. Stage 2 adds fixed work, B2B invoices, acquisition consent, private cases and funded fiscal controls. New actions need their scoped authority and an effective approved policy.</p>
    <div className="bank-table-wrap"><table><thead><tr><th>Rule layer</th><th>Version</th><th>Effective status</th></tr></thead>
      <tbody>{draftRules.map((rule) => <tr key={rule.id}><td>{rule.layer}</td><td>{rule.version}</td><td>Review draft · see Rules & cases for durable publication status</td></tr>)}</tbody></table></div>
    <p>Reading the draft does not activate fines, asset restrictions, UBI, currency issuance or legacy-capital conversion. Existing Banking policy is separate.</p>
    <div className="bank-actions"><a href={bankRulesUrl(window.location.hostname)}>Read rules & policies</a><a href={bankCompanyUrl(window.location.hostname)}>Company workspace</a></div>
  </section>;
}
