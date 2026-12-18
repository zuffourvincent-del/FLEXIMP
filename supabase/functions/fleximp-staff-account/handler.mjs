export function staffHandler(deps) {
  const origin = 'https://zuffourvincent-del.github.io';
  const headers = {'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type','Access-Control-Allow-Methods':'POST, OPTIONS','Cache-Control':'no-store','Content-Type':'application/json','Vary':'Origin'};
  const out = (status, code, ok=false) => Response.json({ok,code},{status,headers});
  return async (req) => {
    const from = req.headers.get('origin');
    if (from && from !== origin) return out(403,'forbidden');
    if (req.method === 'OPTIONS') return new Response(null,{status:204,headers});
    if (req.method !== 'POST') return out(405,'method');
    const jwt = /^Bearer (\S+)$/i.exec(req.headers.get('authorization') || '')?.[1];
    if (!jwt) return out(401,'unauthorized');
    try {
      const caller = await deps.caller(jwt);
      if (!caller) return out(403,'forbidden');
      if (Number(req.headers.get('content-length') || 0)>2048) return out(413,'invalid');
      const raw = await req.text();
      if (raw.length > 2048) return out(413,'invalid');
      let input;
      try { input=JSON.parse(raw); } catch { return out(400,'invalid'); }
      if (!input || typeof input !== 'object' || Array.isArray(input)) return out(400,'invalid');
      const {action,email,password,role}=input;
      if (!['create','reset'].includes(action) || typeof email !== 'string'
          || !/^[a-z0-9][a-z0-9._-]{0,63}@(flexknit\.com|accord-knits\.com)$/.test(email)
          || typeof password !== 'string' || Array.from(password).length < 12
          || new TextEncoder().encode(password).length > 72) return out(200,'invalid');
      if (action === 'create') {
        if (!['viewer','editor'].includes(role)) return out(200,'invalid');
        const created = await deps.create(email,password);
        if (created !== 'created') return out(200,created === 'exists' ? 'exists' : 'failed');
        const assigned = await caller.assign(email,role);
        return assigned ? out(200,'created',true) : out(200,'role_pending');
      }
      const target = await caller.target(email);
      if (!target) return out(200,'not_staff');
      return await deps.reset(target,password) ? out(200,'reset',true) : out(200,'failed');
    } catch {
      return out(500,'failed');
    }
  };
}
