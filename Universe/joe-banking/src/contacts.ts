import type { Customer, Env } from "./env";
import { ApiError, json, readBody, textField } from "./http";
import { rateLimit } from "./banking";

export interface SavedContact {
  id: number;
  recipientType: "member" | "company" | "bank";
  recipientId: string;
  nickname: string;
  name: string;
  handle: string | null;
  accountNumber: string | null;
  active: boolean;
}
export async function contactsInstalled(e: Env) {
  return Boolean(await e.DB.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bank_contacts'").first());
}
async function target(e: Env, owner: string, kind: SavedContact["recipientType"], id: string) {
  if (kind === "member") {
    const row = await e.DB.prepare("SELECT display_name AS name,username AS handle,status FROM bank_customers c WHERE id=? AND id!=? AND (role='member' OR joe_auth_user_id IS NOT NULL) AND EXISTS(SELECT 1 FROM bank_accounts a WHERE a.customer_id=c.id AND a.account_kind='transaction')").bind(id,owner).first<{name:string;handle:string;status:string}>();
    return row ? {name:row.name,handle:row.handle,accountNumber:null,active:row.status==="active"} : null;
  }
  if (!/^[1-9]\d{0,14}$/.test(id)) return null;
  const row = await e.DB.prepare("SELECT display_name AS name,handle,account_number AS accountNumber,state FROM receiving_directory WHERE id=? AND kind=?").bind(Number(id),kind).first<{name:string;handle:string|null;accountNumber:string;state:string}>();
  return row ? {name:row.name,handle:row.handle,accountNumber:row.accountNumber,active:row.state==="active"} : null;
}
function nickname(value: unknown) {
  const name=textField(value ?? "", "nickname",80,false);
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new ApiError(400,"INVALID_FIELD","Use a nickname without control characters.");
  return name;
}
export async function handleContacts(r: Request, e: Env, actor: Customer): Promise<Response|null> {
  const u=new URL(r.url),match=/^\/v1\/contacts(?:\/([1-9]\d{0,14}))?$/.exec(u.pathname);
  if (!match) return null;
  if (!await contactsInstalled(e)) throw new ApiError(503,"FOUNDATIONS_MIGRATION_REQUIRED","Saved recipients need the 1.0.1-beta database update.");
  const id=match[1]?Number(match[1]):null;
  if (r.method==="GET" && id===null) {
    const before=u.searchParams.get("before");
    if (before && !/^[1-9]\d{0,14}$/.test(before)) throw new ApiError(400,"INVALID_CURSOR","Choose a valid saved-recipient page.");
    const rows=await e.DB.prepare(`SELECT b.id,b.recipient_type,b.recipient_id,b.nickname,
      CASE WHEN b.recipient_type='member' THEN c.display_name ELSE d.display_name END AS name,
      CASE WHEN b.recipient_type='member' THEN c.username ELSE d.handle END AS handle,
      d.account_number AS account_number,
      CASE WHEN b.recipient_type='member' AND EXISTS(SELECT 1 FROM bank_accounts a WHERE a.customer_id=c.id AND a.account_kind='transaction') THEN c.status WHEN b.recipient_type!='member' THEN d.state ELSE NULL END AS recipient_status
      FROM bank_contacts b
      LEFT JOIN bank_customers c ON b.recipient_type='member' AND c.id=b.recipient_id AND (c.role='member' OR c.joe_auth_user_id IS NOT NULL)
      LEFT JOIN receiving_directory d ON b.recipient_type!='member' AND d.id=CAST(b.recipient_id AS INTEGER) AND d.kind=b.recipient_type
      WHERE b.owner_id=? AND b.id<? ORDER BY b.id DESC LIMIT 51`).bind(actor.id,before?Number(before):Number.MAX_SAFE_INTEGER)
      .all<{id:number;recipient_type:SavedContact["recipientType"];recipient_id:string;nickname:string;name:string|null;handle:string|null;account_number:string|null;recipient_status:string|null}>();
    const selected=rows.results.slice(0,50);
    const items=selected.map(row=>({id:row.id,recipientType:row.recipient_type,recipientId:row.recipient_id,nickname:row.nickname,
      name:row.name??"Unavailable recipient",handle:row.handle,accountNumber:row.account_number,active:row.recipient_status==="active"} satisfies SavedContact));
    return json({items,nextCursor:rows.results.length>50?String(selected.at(-1)!.id):null});
  }
  if (r.method==="POST" && id===null) {
    await rateLimit(e,actor.id,"contacts",30);
    const b=await readBody(r),kind=b.recipientType;
    if (kind!=="member"&&kind!=="company"&&kind!=="bank") throw new ApiError(400,"INVALID_FIELD","Choose a member, company or bank recipient.");
    const recipientId=textField(b.recipientId,"recipient ID",128),label=nickname(b.nickname);
    const payee=await target(e,actor.id,kind,recipientId);
    if (!payee?.active) throw new ApiError(409,"RECIPIENT_UNAVAILABLE","Choose an active verified recipient.");
    const existing=await e.DB.prepare("SELECT id FROM bank_contacts WHERE owner_id=? AND recipient_type=? AND recipient_id=?").bind(actor.id,kind,recipientId).first<{id:number}>();
    if(existing)return json({id:existing.id,saved:true},200);
    const count=await e.DB.prepare("SELECT COUNT(*) AS n FROM bank_contacts WHERE owner_id=?").bind(actor.id).first<{n:number}>();
    if(Number(count?.n)>=500)throw new ApiError(409,"CONTACT_LIMIT","Your saved-recipient list is full.");
    await e.DB.prepare("INSERT INTO bank_contacts(owner_id,recipient_type,recipient_id,nickname) SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM bank_contacts WHERE owner_id=?)<500 ON CONFLICT(owner_id,recipient_type,recipient_id) DO NOTHING").bind(actor.id,kind,recipientId,label,actor.id).run();
    const saved=await e.DB.prepare("SELECT id FROM bank_contacts WHERE owner_id=? AND recipient_type=? AND recipient_id=?").bind(actor.id,kind,recipientId).first<{id:number}>();
    if(!saved)throw new ApiError(409,"CONTACT_LIMIT","Your saved-recipient list is full.");
    return json({id:saved.id,saved:true},201);
  }
  if(id!==null && ["PATCH","DELETE"].includes(r.method)) {
    await rateLimit(e,actor.id,"contacts",30);
    const own=await e.DB.prepare("SELECT id FROM bank_contacts WHERE id=? AND owner_id=?").bind(id,actor.id).first();
    if (!own) throw new ApiError(404,"NOT_FOUND","This saved recipient was not found.");
    if(r.method==="DELETE")await e.DB.prepare("DELETE FROM bank_contacts WHERE id=? AND owner_id=?").bind(id,actor.id).run();
    else {
      const b=await readBody(r);
      if(Object.keys(b).some(k=>k!=="nickname"))throw new ApiError(400,"CONTACT_IDENTITY_IMMUTABLE","Only the nickname can be edited. Save a different recipient separately.");
      await e.DB.prepare("UPDATE bank_contacts SET nickname=?,updated_at=unixepoch() WHERE id=? AND owner_id=?").bind(nickname(b.nickname),id,actor.id).run();
    }
    return json({id,removed:r.method==="DELETE"});
  }
  throw new ApiError(405,"METHOD_NOT_ALLOWED","Use a supported saved-recipient action.");
}
