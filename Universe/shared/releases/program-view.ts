export interface ProgramApplication {id:string;borrower_kind:"member"|"company";customer_id:string|null;company_id:string|null;purpose:string;principal_cents:number;term_weeks:number;state:string;requested_by:string}
export interface ProgramOffer extends ProgramApplication {application_id:string;terms_json:string;terms_hash:string;expires_at:number;commitment_id:string}
export interface ProgramLoan {id:string;borrower_kind:string;company_id:string|null;customer_id:string|null;principal_outstanding_cents:number;interest_due_cents:number;fee_due_cents:number;state:string;checkpoint_at:number;terms_json:string}
export interface ProgramSavings {id:string;kind:"fixed"|"demand";state:string;principal_cents:number;earned_cents:number;weekly_rate_ppm:number|null;term_weeks:number|null;funded_until:number;accepted_at:number;maturity_at:number|null}
export interface ProgramView {
  bankReview?:{id:string;company_id:string;company_name:string;amount_cents:number;reference:string;description:string;created_at:number}[];
  installed:boolean;active:boolean;policyId:string|null;rulesHash:string;ratePpm:number|null;
  capacity:{reserveCents:number;floorCents:number;interestCommittedCents:number;otherCommittedCents:number;memberCents:number;companyCents:number;globalCents:number;depositFundingCents:number;memberOutstandingCents:number;companyOutstandingCents:number};
  companies:{id:string;display_name:string;posted_cents:number;available_cents:number;owner_id:string|null;handle:string|null}[];
  applications:ProgramApplication[];offers:ProgramOffer[];loans:ProgramLoan[];savings:ProgramSavings[];
  installments:{contract_id:string;installment_number:number;due_at:number;principal_cents:number;principal_paid_cents:number}[];
  notices:{id:string;message:string;created_at:number}[];
  admissions:{id:string;company_id:string;state:string;terms_json:string|null;exchange_asset_id:string|null}[];
}
