(() => {
  'use strict';
  const config = window.FLEXIMP_CONFIG || {};
  if (!window.supabase || !/^https:\/\/[a-z0-9]+\.supabase\.co\/?$/.test(config.url || '') ||
      !/^sb_publishable_[A-Za-z0-9_-]+$/.test(config.publishableKey || '') ||
      config.publishableKey.endsWith('_REPLACE_ME')) {
    window.FLEXIMP_CLOUD = null;
    return;
  }
  const client = window.supabase.createClient(config.url, config.publishableKey, {
    auth: { storage: window.sessionStorage, persistSession: true, autoRefreshToken: true,
      detectSessionInUrl: true, flowType: 'implicit', storageKey: 'fleximp-auth-v1' }
  });
  window.FLEXIMP_CLOUD = {
    onSession: callback => client.auth.onAuthStateChange((_event, session) => {
      // Avoid awaiting a second Supabase call inside its auth callback.
      setTimeout(() => callback(session?.user?.id || null), 0);
    }),
    signIn: email => client.auth.signInWithOtp({email, options: {
      shouldCreateUser: false,
      emailRedirectTo: new URL('./', location.href).href
    }}),
    passwordSignIn: (email, password) => client.auth.signInWithPassword({email,password}),
    setPassword: password => client.auth.updateUser({password}),
    activity: filters => client.rpc('fleximp_admin_activity', filters),
    signOut: () => client.auth.signOut({scope: 'local'}),
    load: () => client.rpc('fleximp_get_state'),
    save: (revision, orders) => client.rpc('fleximp_save_orders', {
      expected_revision: revision, proposed_orders: orders
    }),
    history: orderId => client.rpc('fleximp_order_history', {p_order_id: orderId}),
    invitations: () => client.functions.invoke('fleximp-invite', {body: {action: 'list'}}),
    invite: (email, role) => client.functions.invoke('fleximp-invite', {body: {action: 'send', email, role}}),
    members: () => client.rpc('fleximp_members'),
    setMember: (email, role) => client.rpc('fleximp_set_member', {
      member_email: email, new_role: role
    })
  };
})();
