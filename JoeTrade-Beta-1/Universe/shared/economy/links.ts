const loopback = (host: string) =>
  ["127.0.0.1", "localhost", "[::1]"].includes(host);
export function bankSiteUrl(host: string, member?: "alice" | "bob") {
  return loopback(host)
    ? `http://127.0.0.1:4180/${member ? "?member=" + member : ""}`
    : "https://bank.joe-univer.se/";
}
export function stockAccountUrl(host: string, member?: "alice" | "bob") {
  return loopback(host)
    ? `http://127.0.0.1:4173/account${member ? "?member=" + member : ""}`
    : "https://stock.joe-univer.se/account";
}
export function bankCompanyUrl(host: string, member?: "alice" | "bob") {
  const url = new URL(bankSiteUrl(host, member));
  url.pathname = "/company";
  return url.href;
}
export function bankRulesUrl(host: string) {
  const url = new URL(bankSiteUrl(host));
  url.pathname = "/rules";
  return url.href;
}
export function bankTransactionsUrl(host: string, member?: "alice" | "bob") {
  const url = new URL(bankSiteUrl(host, member));
  url.pathname = "/transactions";
  return url.href;
}
