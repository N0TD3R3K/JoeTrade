export interface Env {
  DB: D1Database;
  ENVIRONMENT?: string;
  BANKING_MODE?: string;
  INTERNAL_API_KEY: string;
  BANKING_API_URL?:string;
  LOCAL_DEMO?:string;
  LOCAL_SERVICE_SECRET?:string;
  JOEAUTH_ISSUER?:string;
  JOEAUTH_SERVICE_CLIENT_ID?:string;
  JOEAUTH_SERVICE_CLIENT_SECRET?:string;
}
