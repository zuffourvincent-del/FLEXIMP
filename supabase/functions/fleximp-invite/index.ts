import { createClient } from "npm:@supabase/supabase-js@2.95.3";
import { createInviteHandler } from "./handler.ts";

const url = Deno.env.get("SUPABASE_URL") || "";
const secret = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const redirectTo = Deno.env.get("FLEXIMP_INVITE_REDIRECT_URL") ||
  "https://zuffourvincent-del.github.io/FLEXIMP/team/";

const expected = new URL(redirectTo);
if (expected.protocol !== "https:" || !expected.pathname.endsWith("/") ||
    expected.username || expected.password || expected.search || expected.hash) {
  throw new Error("FLEXIMP_INVITE_REDIRECT_URL must be a fixed HTTPS directory URL");
}
if (!url || !secret) throw new Error("Supabase Edge Function credentials unavailable");

const server = createClient(url, secret, {
  auth: { persistSession: false, autoRefreshToken: false },
});

Deno.serve(createInviteHandler({
  origin: expected.origin,
  redirectTo: expected.href,
  deliveryReady: Deno.env.get("FLEXIMP_INVITE_DELIVERY_READY") === "true",
  async getUser(jwt) {
    const { data, error } = await server.auth.getUser(jwt);
    return !error && data.user && !data.user.is_anonymous ? data.user.id : null;
  },
  async rpc(name, args) {
    return await server.rpc(name, args);
  },
  async invite(email, redirect) {
    const { data, error } = await server.auth.admin.inviteUserByEmail(email, { redirectTo: redirect });
    return { userId: error ? null : data.user?.id, code: error?.code };
  },
}));
