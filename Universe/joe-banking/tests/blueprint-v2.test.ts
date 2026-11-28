import { favorableFreezePreview } from "../../shared/governance/transition";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { acquisitionPreview, standardFormationPreview } from "../../shared/economy/blueprint-v2";
import { draftRules, governanceReadiness, isRuleEffective, restrictionDurationLabel, sanctionCatalog } from "../../shared/governance/registry";
import { bankCompanyUrl, bankRulesUrl } from "../../shared/economy/links";
import { bankPageForPath, bankPagePath } from "../web/routes";
import worker from "../src/index";
import { TestD1 } from "./database";

describe("Blueprint V2 foundations", () => {
  it("conserves the standard formation contribution and rejects undefined variants", () => {
    const p = standardFormationPreview();
    expect(p).toEqual({ contributionCents: 500000, lockedCents: 100000, operatingCents: 400000 });
    expect(p.lockedCents + p.operatingCents).toBe(p.contributionCents);
    for (const amount of [0, 1000000, 500000.1, NaN]) expect(() => standardFormationPreview(amount)).toThrow();
  });
  it("calculates consideration only, with deterministic cent rounding and no silent liability deduction", () => {
    expect(acquisitionPreview(100000, 400000)).toBe(300000);
    expect(acquisitionPreview(100000, 400001)).toBe(300001);
    expect(acquisitionPreview(100000, 0)).toBe(100000);
    for (const amount of [-1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER]) expect(() => acquisitionPreview(amount, 0)).toThrow();
  });
  it("keeps every V2 rule and monetary/enforcement capability inactive", () => {
    expect(draftRules).toHaveLength(3);
    expect(draftRules.every((rule) => !isRuleEffective(rule, 9999999999))).toBe(true);
    expect(Object.entries(governanceReadiness).filter(([key]) => key.endsWith("Available")).every(([, value]) => value === false)).toBe(true);
    const rule = { ...draftRules[0], status: "published" as const, approvedBy: "reviewer", approvedAt: 100,
      publishedAt: 200, effectiveAt: 300, publicLocation: "https://example.test/rules", termsHash: "reviewed-content-hash" };
    expect(isRuleEffective(rule, 299)).toBe(false);
    expect(isRuleEffective(rule, 300)).toBe(true);
    expect(isRuleEffective({ ...rule, approvedBy: null }, 300)).toBe(false);
    expect(isRuleEffective({ ...rule, publishedAt: 301 }, 400)).toBe(false);
    expect(isRuleEffective({ ...rule, status: "approved" }, 400)).toBe(false);
  });
  it("retains all 26 four-level offenses and already converted punitive durations", () => {
    const expected = [5, 7, 6, 3, 5].flatMap((n, i) => Array.from({ length: n }, (_, j) => `${i + 2}.${String(j + 1).padStart(2, "0")}`));
    expect(sanctionCatalog.map((a) => a.article)).toEqual(expected);
    expect(sanctionCatalog.every((a) => a.levels.map((l) => l.severity).join(",") === "I,II,III,IV")).toBe(true);
    const manipulation = sanctionCatalog.find((a) => a.article === "2.01")!;
    expect(manipulation.levels.map((l) => l.fineCents)).toEqual([50000, 100000, 250000, 500000]);
    expect(manipulation.levels.map((l) => l.restrictions[0].durationSeconds)).toEqual([129600, 345600, 604800, 1296000]);
    expect(sanctionCatalog.find((a) => a.article === "2.03")!.levels[0].restrictions).toEqual([]);
    expect(sanctionCatalog.find((a) => a.article === "2.02")!.levels[3].restrictions[0].durationSeconds).toBe(14 * 86400);
    expect(sanctionCatalog.find((a) => a.article === "6.05")!.levels.map((l) => l.fineCents)).toEqual([10000, 50000, 150000, 150000]);
    expect(restrictionDurationLabel(36 * 3600)).toBe("36 hours");
    expect(restrictionDurationLabel(48 * 3600)).toBe("2 days");
    expect(restrictionDurationLabel(11 * 86400)).toBe("11 days");
    expect(() => restrictionDurationLabel(49 * 3600)).toThrow();
    const text = readFileSync(new URL("../../shared/governance/jutl-v2.txt", import.meta.url), "utf8");
    for (const article of expected) expect(text).toContain(`Article ${article} —`);
    expect(text).toContain("Article 7.12 —");
    expect(text).toContain("NOT EFFECTIVE");
  });
  it("keeps public rule reading independent of sign-in and does not create money", async () => {
    const db = new TestD1();
    try {
      const before = db.db.prepare("SELECT * FROM bank_accounts ORDER BY id").all();
      const r = await worker.fetch(new Request("http://127.0.0.1:4180/v1/rules"), db.env());
      expect(r.status).toBe(200);
      expect((await r.json() as any).data).toMatchObject({ offenseCount: 26, enforcementAvailable: false });
      expect(db.db.prepare("SELECT * FROM bank_accounts ORDER BY id").all()).toEqual(before);
    } finally { db.db.close(); }
  });
  it("links the company workspace to Banking with local identity and production domains", () => {
    expect(bankCompanyUrl("127.0.0.1", "bob")).toBe("http://127.0.0.1:4180/company?member=bob");
    expect(bankCompanyUrl("stock.joe-univer.se", "alice")).toBe("https://bank.joe-univer.se/company");
    expect(bankRulesUrl("stock.joe-univer.se")).toBe("https://bank.joe-univer.se/rules");
    expect(bankPageForPath("/company/")).toBe("My Company");
    expect(bankPagePath("My Company")).toBe("/company");
  });
  it("prepares favorable legacy freeze transitions without restarting or halving V2 again",()=>{
    const base={sourceSchedule:"v1-unconverted" as const,originalDecision:"old_decision",evidence:"Original schedule and actual protective time",originalStart:1000000,originalDurationSeconds:7*86400,protectedCreditSeconds:3600,now:1000000+2*86400};
    const p=favorableFreezePreview(base);expect(p.durationSeconds).toBe(4*86400-3600);expect(p.expiresAt).toBe(base.originalStart+p.durationSeconds);expect(p.liveChangeAuthorized).toBe(false);
    expect(favorableFreezePreview({...base,sourceSchedule:"v2",originalDurationSeconds:4*86400,protectedCreditSeconds:0}).durationSeconds).toBe(4*86400);
    expect(favorableFreezePreview({...base,now:1000000+5*86400}).remainingSeconds).toBe(0);
    expect(()=>favorableFreezePreview({...base,originalDurationSeconds:5*86400})).toThrow();
  });

});
