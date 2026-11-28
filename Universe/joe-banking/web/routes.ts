export const BANK_DESTINATIONS = [
  { title: "Account Balance", path: "/account" },
  { title: "Transaction", path: "/transactions" },
  { title: "Company payment", path: "/pay" },
  { title: "My Company", path: "/company" },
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
