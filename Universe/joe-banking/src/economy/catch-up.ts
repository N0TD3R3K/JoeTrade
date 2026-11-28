import type { Env } from "../env";
import { calendar, weekBounds } from "../../../shared/economy/runtime";
import { all, one, q, type Input } from "./core";
import { dueItems, attemptJob } from "./jobs";
import { taxEvidenceCurrent } from "./circulation";
/** Bounded receipt scans retain each original NY period; actual payments keep today's timestamp. */
export async function catchUpPeriods(e: Env, now: number, run: (key: string, action: string, input: Input) => Promise<unknown>) {
  const directRevenue=await (await import("./receiving")).receivingInstalled(e) ? "OR EXISTS(SELECT 1 FROM direct_payments p WHERE p.ledger_id=t.id AND p.kind='service')" : "";
  for (const scan of ["income", "revenue"] as const) {
    const cursor = await one(e, "SELECT last_item FROM economy_job_cursors WHERE queue=?", `history_${scan}`);
    const rows = scan === "income" ? await all(e, "SELECT rowid AS scan_id,customer_id AS subject_id,occurred_at AS occurred FROM economy_income_events WHERE rowid>? ORDER BY rowid LIMIT 50", Number(cursor?.last_item ?? 0)) : await all(e, `SELECT t.rowid AS scan_id,a.company_id AS subject_id,t.created_at AS occurred FROM ledger_transactions t JOIN ledger_lines l ON l.transaction_id=t.id AND l.amount_cents>0 JOIN economy_accounts a ON a.account_id=l.account_id AND a.purpose='company_operating' WHERE t.state='posted' AND t.rowid>? AND (
      EXISTS(SELECT 1 FROM commerce_operations o WHERE o.ledger_transaction_id=t.id AND o.kind!='refund') OR
      EXISTS(SELECT 1 FROM business_invoices i WHERE i.ledger_id=t.id) OR
      EXISTS(SELECT 1 FROM fiscal_budgets b WHERE b.ledger_id=t.id AND b.purpose='procurement') ${directRevenue}) ORDER BY t.rowid,a.company_id LIMIT 50`, Number(cursor?.last_item ?? 0));
    const statements = rows.map((r) => q(e, "INSERT INTO due_period_jobs(queue,subject_id,period_key,created_at) VALUES(?,?,?,?) ON CONFLICT(queue,subject_id,period_key) DO UPDATE SET state='due'", scan === "income" ? "historical_assessments" : "historical_payroll", r.subject_id, calendar(r.occurred).weekKey, now));
    if (rows.length) statements.push(q(e, "INSERT INTO economy_job_cursors(queue,last_item,updated_at) VALUES(?,?,?) ON CONFLICT(queue) DO UPDATE SET last_item=excluded.last_item,updated_at=excluded.updated_at", `history_${scan}`, String(rows.at(-1)!.scan_id), now));
    if (statements.length) await e.DB.batch(statements);
  }
  const checkpoint = await one(e, "SELECT complete_through FROM economy_exchange_checkpoint WHERE singleton=1");
  for (const queue of ["historical_payroll", "historical_assessments"]) {
    for (const job of await dueItems(e, queue, "SELECT *,subject_id||':'||period_key AS item_id FROM due_period_jobs WHERE queue=? AND state='due' AND period_key<?", [queue, calendar(now).weekKey])) {
      await attemptJob(e, queue, job, now, async () => {
        const key = `${queue}_${await (await import("../http")).sha256(job.item_id)}`;
        if (queue === "historical_payroll") {
          const company = await one(e, "SELECT employee_pool_bps FROM economy_companies WHERE id=?", job.subject_id);
          if (company?.employee_pool_bps == null) return { state: "pending", reason: "No accepted revenue payroll pool." };
          if (!await one(e, "SELECT 1 FROM company_payroll_runs WHERE company_id=? AND period_key=?", job.subject_id, job.period_key)) await run(key, "payroll.run", { companyId: job.subject_id, week: job.period_key });
        } else {
          const [, end] = weekBounds(job.period_key);
          if (!checkpoint || checkpoint.complete_through < end) return { state: "pending", reason: "Exchange income cutoff is incomplete." };
          const prior = await one(e, "SELECT * FROM weekly_tax_assessments WHERE customer_id=? AND week_key=? ORDER BY revision DESC LIMIT 1", job.subject_id, job.period_key);
          if (!prior || !await taxEvidenceCurrent(e, prior)) await run(`${key}_${prior?.revision ?? 0}`, "tax.assess", { customerId: job.subject_id, week: job.period_key, ...(prior ? { supersedesId: prior.id, evidence: "Receipt-backed closed-period catch-up; original income timestamps retained." } : {}) });
        }
        await e.DB.prepare("UPDATE due_period_jobs SET state='complete' WHERE queue=? AND subject_id=? AND period_key=?").bind(queue, job.subject_id, job.period_key).run();
        return { state: "complete" };
      });
    }
  }
}
