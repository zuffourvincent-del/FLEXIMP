type Params = Record<string, unknown>;
type Deps = {
  origin: string;
  redirectTo: string;
  deliveryReady: boolean;
  getUser: (jwt: string) => Promise<string | null>;
  rpc: (name: string, args: Params) => Promise<{ data: unknown; error: { code?: string } | null }>;
  invite: (email: string, redirectTo: string) => Promise<{ userId?: string | null; code?: string }>;
};

const EMAIL = /^[a-z0-9_%+-]+(?:\.[a-z0-9_%+-]+)*@(flexknit\.com|accord-knits\.com)$/;
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const DEFINITE_MAIL_FAILURES = new Set(["email_address_not_authorized", "over_email_send_rate_limit"]);
const errors: Record<string, [number, string]> = {
  invalid_request: [400, "Invalid invitation request."],
  invalid_email: [400, "Use a flexknit.com or accord-knits.com work email."],
  invalid_role: [400, "Choose Viewer or Editor."],
  unauthorized: [401, "Please sign in again."],
  not_admin: [403, "Only a FLEXIMP Admin can manage invitations."],
  already_registered: [409, "This address already has a sign-in account. Manage its role separately."],
  invite_locked: [409, "An invitation already exists or needs review. It was not sent again."],
  rate_limited: [429, "Too many recent invitation requests. Try again later."],
  mail_not_configured: [503, "Work email delivery must be configured before sending invitations."],
  delivery_unavailable: [503, "Supabase did not confirm sending. Check the invitation list before trying again."],
  needs_review: [503, "The invitation outcome needs review. Do not send a duplicate."],
  unavailable: [503, "Invitation setup is temporarily unavailable."],
};

async function readBody(request: Request): Promise<Params | null> {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type") || "")) return null;
  if (!request.body) return null;
  const reader = request.body.getReader();
  try {
    const bytes = new Uint8Array(2048);
    let len = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (len + value.length > bytes.length) {
        void reader.cancel().catch(() => {});
        return null;
      }
      bytes.set(value, len);
      len += value.length;
    }
    const body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, len)));
    return body && typeof body === "object" && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

export function createInviteHandler(deps: Deps) {
  return async (request: Request): Promise<Response> => {
    const origin = request.headers.get("Origin");
    const headers: Record<string, string> = {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      "Vary": "Origin",
    };
    if (origin === deps.origin) {
      Object.assign(headers, {
        "Access-Control-Allow-Origin": deps.origin,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
      });
    }
    const json = (body: Params, status = 200) => Response.json(body, { status, headers });
    const fail = (code: string) => {
      const [status, message] = Object.hasOwn(errors, code) ? errors[code] : errors.unavailable;
      return json({ code: Object.hasOwn(errors, code) ? code : "unavailable", error: message }, status);
    };
    const dbFailure = (error: { code?: string }) => fail(error.code === "42501" ? "not_admin" : "unavailable");
    if (origin && origin !== deps.origin) return json({ code: "origin_not_allowed" }, 403);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (request.method !== "POST") return json({ code: "method_not_allowed" }, 405);

    try {
      const bearer = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i.exec(
        request.headers.get("Authorization") || "",
      );
      if (!bearer || bearer[1].length > 8192) return fail("unauthorized");
      const actor = await deps.getUser(bearer[1]);
      if (!actor || !UUID.test(actor)) return fail("unauthorized");

      const body = await readBody(request);
      if (!body) return fail("invalid_request");
      if (body.action === "list" || (body.action === "send" && !deps.deliveryReady)) {
        const listed = await deps.rpc("fleximp_invites_list", { p_actor: actor });
        if (listed.error) return dbFailure(listed.error);
        if (body.action === "send") return fail("mail_not_configured");
        if (!Array.isArray(listed.data)) return fail("unavailable");
        return json({ invitations: listed.data, delivery_ready: deps.deliveryReady });
      }
      if (body.action !== "send") return fail("invalid_request");
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      if (email.length > 128 || !EMAIL.test(email)) return fail("invalid_email");
      const role = body.role;
      if (role !== "viewer" && role !== "editor") return fail("invalid_role");

      const attempt = crypto.randomUUID();
      const reserved = await deps.rpc("fleximp_invites_begin", {
        p_actor: actor, p_email: email, p_role: role, p_attempt: attempt,
      });
      if (reserved.error) return dbFailure(reserved.error);
      if (reserved.data !== "reserved") return fail(String(reserved.data));

      let userId: string | null = null;
      let definiteFailure = false;
      try {
        const outcome = await deps.invite(email, deps.redirectTo);
        if (outcome.userId && UUID.test(outcome.userId)) userId = outcome.userId;
        if (!userId && outcome.code) definiteFailure = DEFINITE_MAIL_FAILURES.has(outcome.code);
      } catch {
        // An interruption can happen after the provider sent mail. Keep the reservation
        // and never retry automatically or log an address, link, bearer, or raw error.
      }

      try {
        const finalized = await deps.rpc("fleximp_invites_finish", {
          p_actor: actor, p_email: email, p_attempt: attempt,
          p_recipient: userId, p_definite_failure: definiteFailure,
        });
        if (finalized.error || !finalized.data || typeof finalized.data !== "object") return fail("needs_review");
        const result = finalized.data as Params;
        if (Object.hasOwn(result, "invitation")) return json({ invitation: result.invitation }, 201);
        return fail(String(result.code));
      } catch {
        return fail("needs_review");
      }
    } catch {
      return fail("unavailable");
    }
  };
}
