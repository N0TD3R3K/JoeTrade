export const BANK_DESTINATIONS = [
  { title: "Account Balance", path: "/account" },
  { title: "Transaction", path: "/transactions" },
  { title: "Company payment", path: "/pay" },
  { title: "My Company", path: "/company" },
  { title: "Subscriptions & Billing", path: "/subscriptions" },
  { title: "Notices & Agreements", path: "/cases" },
  { title: "Tax Bills", path: "/tax-bills" },
  { title: "Assistance", path: "/assistance" },
  { title: "Interest Rate", path: "/rates" },
  { title: "Deposits", path: "/deposits" },
  { title: "Loans", path: "/loans" },
  { title: "Inbox", path: "/inbox" },
] as const;
export type BankPage = (typeof BANK_DESTINATIONS)[number]["title"];
export const bankPageForPath = (path: string): BankPage =>
  path.startsWith("/pay/") ? "Company payment" : BANK_DESTINATIONS.find((d) => d.path === path.replace(/\/+$/, ""))?.title ?? "Account Balance";
export const bankPagePath = (page: BankPage) => BANK_DESTINATIONS.find((d) => d.title === page)!.path;
export const BANK_DOCS_BASE = "https://docs.joe-univer.se/joebank/";
const BANK_DOC_PATHS: Record<BankPage, string> = {
  "Account Balance": "balances-and-accounts/",
  "Transaction": "transfers-and-bills/",
  "Company payment": "payments-and-subscriptions/",
  "My Company": "companies-and-payroll/",
  "Subscriptions & Billing": "payments-and-subscriptions/#subscriptions--automatic-billing",
  "Notices & Agreements": "taxes-and-safety/",
  "Tax Bills": "taxes-and-safety/#grants-taxes--assistance",
  "Assistance": "taxes-and-safety/#grants-taxes--assistance",
  "Interest Rate": "rates-deposits-and-loans/#the-weekly-joe-rate",
  "Deposits": "rates-deposits-and-loans/#fixed-term-deposits",
  "Loans": "rates-deposits-and-loans/#loans--reserves",
  "Inbox": "transfers-and-bills/#person-to-person-wires--your-inbox",
};
export const bankDocUrl = (page: BankPage) => `${BANK_DOCS_BASE}${BANK_DOC_PATHS[page]}`;
