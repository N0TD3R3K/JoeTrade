import { describe, expect, it } from "vitest";
import { V101_POLICY as p, V101_CAPABILITIES, planCapitalIncrease, creditCapacity, validateCreditRequest, principalInstallments,
  accrueSimpleInterest, quoteFixedDeposit, quoteEarlyFixedDeposit, demandInterestCommitment, lateFeeAtCutoff, quotePublicOffering,
  fixedBillingReplacement, WEEK_SECONDS } from "../../shared/releases/v101";

const empty={reserveCents:50_000_000,interestCommittedCents:0,otherCommittedCents:0,memberOutstandingCents:0,companyOutstandingCents:0,memberOffersCents:0,companyOffersCents:0};
describe("1.0.1-beta financial contracts (no accounts)",()=>{
  it("records selected policy without advertising dormant products as active",()=>{
    expect(p.memberLoanBudgetCents+p.companyLoanBudgetCents).toBe(p.totalLoanBudgetCents);
    expect(p.reserveCapitalCents-p.reserveFloorCents).toBe(p.totalLoanBudgetCents);
    expect(V101_CAPABILITIES.companyLoans).toBe(false);expect(V101_CAPABILITIES.reserveCapitalCommand).toBe(false);
  });
  it("adds approved capital while preserving the bank's actual earned/spent cash",()=>{
    expect(planCapitalIncrease(10_000_000,9_800_000)).toMatchObject({increaseCents:40_000_000,resultingReserveCents:49_800_000,monetarySupplyChangeCents:40_000_000});
    expect(planCapitalIncrease(50_000_000,49_800_000).increaseCents).toBe(0);
    expect(()=>planCapitalIncrease(60_000_000,60_000_000)).toThrow("Reconcile");
  });
  it("keeps member and company capacity separate and subtracts funded commitments",()=>{
    expect(creditCapacity(empty)).toEqual({globalCents:5_000_000,memberCents:2_000_000,companyCents:3_000_000});
    expect(creditCapacity({...empty,reserveCents:48_000_000,memberOutstandingCents:2_000_000})).toEqual({globalCents:3_000_000,memberCents:0,companyCents:3_000_000});
    expect(creditCapacity({...empty,interestCommittedCents:1_800_000}).globalCents).toBe(3_200_000);
    expect(creditCapacity({...empty,reserveCents:44_000_000}).globalCents).toBe(0);
  });
  it("does not promise the same cash to pending offers or accept missing/invalid state",()=>{
    expect(creditCapacity({...empty,memberOffersCents:1_000_000,companyOffersCents:2_000_000})).toEqual({globalCents:2_000_000,memberCents:1_000_000,companyCents:1_000_000});
    expect(()=>creditCapacity({} as typeof empty)).toThrow();expect(()=>creditCapacity({...empty,memberOffersCents:-1})).toThrow();
  });
  it("supports the selected member/company terms and rejects fractional principal",()=>{
    expect(validateCreditRequest("member",100_000,4).termWeeks).toBe(4);expect(validateCreditRequest("company",3_000_000,2).principalCents).toBe(3_000_000);
    for(const [kind,amount,weeks] of [["member",100001,2],["company",3000001,4],["member",10000.1,2],["member",10000,8]] as const)
      expect(()=>validateCreditRequest(kind,amount,weeks)).toThrow();
  });
  it("conserves installment cents and pays principal remainders earliest",()=>{
    expect(principalInstallments(100003,4)).toEqual([25001,25001,25001,25000]);
    expect(principalInstallments(100003,4).reduce((a,b)=>a+b,0)).toBe(100003);
  });
  it("carries fractional interest across checkpoints instead of rounding each job",()=>{
    const one=accrueSimpleInterest(12345,10000,WEEK_SECONDS);
    let total=0,carry=0;
    for(let day=0;day<7;day++){const a=accrueSimpleInterest(12345,10000,86400,carry);total+=a.interestCents;carry=a.remainderUnits;}
    expect({interestCents:total,remainderUnits:carry}).toEqual(one);
  });
  it.each([[2,20000],[4,60000],[8,180000]])("quotes the approved %i-week fixed deposit without compounding",(weeks,interest)=>{
    expect(quoteFixedDeposit(1000000,weeks)).toMatchObject({interestCents:interest,payoutCents:1000000+interest,maximumInterestCents:interest});
  });
  it("reserves the demand ceiling and keeps early redemption below the fixed promise",()=>{
    expect(demandInterestCommitment(1000000,WEEK_SECONDS)).toBe(20000);
    expect(quoteEarlyFixedDeposit(1000000,2,WEEK_SECONDS,[{ratePpm:18000,seconds:WEEK_SECONDS}])).toMatchObject({principalCents:1000000,interestCents:10000,feeCents:0});
    expect(quoteEarlyFixedDeposit(1000000,8,WEEK_SECONDS,[{ratePpm:5000,seconds:WEEK_SECONDS}]).interestCents).toBe(5000);
    expect(()=>quoteEarlyFixedDeposit(1000000,8,WEEK_SECONDS,[])).toThrow("cover");
  });
  it("applies 24 elapsed hours, one capped fee and no invented minimum",()=>{
    expect(lateFeeAtCutoff(100000,186399,25000,false)).toEqual({assess:false,feeCents:0});
    expect(lateFeeAtCutoff(100000,186400,25000,false)).toEqual({assess:true,feeCents:250});
    expect(lateFeeAtCutoff(100000,186400,200000,false).feeCents).toBe(1000);
    expect(lateFeeAtCutoff(100000,186400,1,false)).toEqual({assess:true,feeCents:0});
    expect(lateFeeAtCutoff(100000,999999,200000,true)).toEqual({assess:false,feeCents:0});
  });
  it("locks exactly J$1,000 and values float against total, not disposable, company cash",()=>{
    const q=quotePublicOffering({cashCents:500000,availableCents:100000,totalShares:1000,publicShares:500,initialPriceCents:500});
    expect(q).toMatchObject({lockedCents:100000,remainingOperatingCents:400000,founderShares:500,publicPercent:50,grossOfferCents:250000});
    expect(quotePublicOffering({cashCents:1000000,availableCents:500000,totalShares:1000,publicShares:500,initialPriceCents:1000}).lockedCents).toBe(100000);
  });
  it.each([
    {cashCents:499999,availableCents:499999,totalShares:1000,publicShares:500,initialPriceCents:500},
    {cashCents:500000,availableCents:99999,totalShares:1000,publicShares:500,initialPriceCents:500},
    {cashCents:500000,availableCents:500000,totalShares:1001,publicShares:500,initialPriceCents:500},
    {cashCents:500000,availableCents:500000,totalShares:1000,publicShares:500,initialPriceCents:499},
    {cashCents:1000000,availableCents:1000000,totalShares:1000,publicShares:500,initialPriceCents:500},
  ])("rejects a listing that violates a cash, price or float bound",input=>{expect(()=>quotePublicOffering(input)).toThrow();});
  it("uses exact arithmetic for larger offerings and rejects overflow",()=>{
    expect(quotePublicOffering({cashCents:1_000_000_000_000,availableCents:100000,totalShares:1000000,publicShares:500000,initialPriceCents:1000000}).grossOfferCents).toBe(500_000_000_000);
    expect(()=>quotePublicOffering({cashCents:500000,availableCents:100000,totalShares:1000000,publicShares:500000,initialPriceCents:1_000_000_000_000})).toThrow();
  });
  it("requires new fixed-price consent and preserves the paid period",()=>{
    const old={companyId:"company",productVersionId:"v1",amountCents:1000,currency:"J$" as const,intervalDays:7,termsHash:"old"};
    expect(fixedBillingReplacement(old,old).freshConsentRequired).toBe(false);
    expect(fixedBillingReplacement(old,{...old,productVersionId:"v2",amountCents:1200,termsHash:"new"})).toEqual({changed:true,stopOldRenewals:true,freshConsentRequired:true,preservePaidThrough:true});
    expect(()=>fixedBillingReplacement(old,{...old,companyId:"other"})).toThrow();
  });
});
