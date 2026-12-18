import { createClient } from "npm:@supabase/supabase-js@2.95.3";
import { staffHandler } from "./handler.mjs";
const url = Deno.env.get("SUPABASE_URL")!;
const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const auth = {persistSession:false,autoRefreshToken:false,detectSessionInUrl:false};
const server = createClient(url,service,{auth});
Deno.serve(staffHandler({
  async caller(jwt: string) {
    const {data:user,error:invalid}=await server.auth.getUser(jwt);
    if (invalid || !user.user || user.user.is_anonymous) return null;
    const client=createClient(url,anon,{auth,global:{headers:{Authorization:`Bearer ${jwt}`}}});
    const {error}=await client.rpc("fleximp_members");
    if (error) return null;
    return {
      async assign(email: string,role: string) {
        const {error}=await client.rpc("fleximp_set_member",{member_email:email,new_role:role});
        return !error;
      },
      async target(email: string) {
        const {data,error}=await client.rpc("fleximp_staff_password_target",{p_email:email});
        return error ? null : data;
      }
    };
  },
  async create(email: string,password: string) {
    const {error}=await server.auth.admin.createUser({email,password,email_confirm:true});
    if (!error) return "created";
    return ["email_exists","user_already_exists"].includes(error.code||"") ? "exists" : "failed";
  },
  async reset(target: string,password: string) {
    const {error}=await server.auth.admin.updateUserById(target,{password});
    return !error;
  }
}));
