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
    passwordSignIn: (email, password) => client.auth.signInWithPassword({email,password}),
    staffAccount: details => client.functions.invoke('fleximp-staff-account', {body:details}),
    setPassword: password => client.auth.updateUser({password}),
    activity: filters => client.rpc('fleximp_admin_activity', filters),
    signOut: (all = false) => client.auth.signOut({scope: all ? 'global' : 'local'}),
    mfaLevel: () => client.auth.mfa.getAuthenticatorAssuranceLevel(),
    mfaFactors: () => client.auth.mfa.listFactors(),
    mfaEnroll: () => client.auth.mfa.enroll({factorType:'totp',issuer:'YDT',friendlyName:'YDT ' + new Date().toISOString().replace(/[^0-9]/g,'')}),
    mfaVerify: (factorId, code) => client.auth.mfa.challengeAndVerify({factorId,code}),
    mfaCancel: factorId => client.auth.mfa.unenroll({factorId}),
    documents: (filters) => client.rpc('ydt_doc_list', filters),
    documentChecklist: order => client.rpc('ydt_doc_checklist', {p_order:order}),
    documentIndex: (id,text) => client.rpc('ydt_doc_set_search_text', {p_id:id,p_text:text}),
    documentTransportSummary: () => client.rpc('ydt_doc_transport_checks'),
    documentCounts: () => client.rpc('ydt_doc_counts'),
    backupManifest: () => client.rpc('ydt_backup_manifest'),
    documentBegin: (details) => client.rpc('ydt_doc_begin', details),
    documentFinish: id => client.rpc('ydt_doc_finish', {p_id:id}),
    documentCancel: id => client.rpc('ydt_doc_cancel', {p_id:id}),
    documentArchive: id => client.rpc('ydt_doc_archive', {p_id:id}),
    documentUpload: (path,file,mime) => client.storage.from('ydt-order-documents').upload(path,file,{upsert:false,contentType:mime,cacheControl:'0'}),
    documentDownload: path => client.storage.from('ydt-order-documents').download(path),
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

