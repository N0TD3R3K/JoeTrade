// Server-side only. Keep confidential client secrets out of browsers and URLs.
export function createJoeAuthBankClient({clientId,clientSecret,bankTarget,issuer="https://auth.joe-univer.se",bankOrigin="https://bank.joe-univer.se"}){
 const post=async(path,body)=>{const r=await fetch(`${issuer}${path}`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({client_id:clientId,client_secret:clientSecret,...body}),redirect:"manual",signal:AbortSignal.timeout(10000)});const data=await r.json();if(!r.ok)throw new Error(data.error??"JoeAuth unavailable");return data;};
 return {
  consentUrl({redirectUri,state,codeChallenge,scopes}){const u=new URL(`${issuer}/authorize/delegate`);const request=Buffer.from(JSON.stringify([{target_app_id:bankTarget,scopes}])).toString("base64url");u.search=new URLSearchParams({client_id:clientId,redirect_uri:redirectUri,state,request,code_challenge:codeChallenge,code_challenge_method:"S256"}).toString();return u.href;},
  exchangeCode:({code,codeVerifier,redirectUri})=>post("/api/delegation/token",{grant_type:"authorization_code",code,code_verifier:codeVerifier,redirect_uri:redirectUri}),
  refresh:({userId,scopes})=>post("/api/delegation/token",{grant_type:"delegation_refresh",user_id:userId,target_app_id:bankTarget,scopes}),
  async bankRequest(token,path,{body,key}={}){if(!/^\/(balance|receipts|receivers(?:\?.*)?|payment-requests(?:\/[a-f0-9]{32})?)$/.test(path))throw new Error("Unsupported delegated Banking endpoint");const r=await fetch(`${bankOrigin}/v1/delegated${path}`,{method:body?"POST":"GET",headers:{authorization:`Bearer ${token}`,"content-type":"application/json",...(key?{"idempotency-key":key}:{})},body:body?JSON.stringify(body):undefined,redirect:"manual",signal:AbortSignal.timeout(10000)});const data=await r.json();if(!r.ok)throw new Error(data.error?.message??"Banking request rejected");return data.data;}
 };
}
