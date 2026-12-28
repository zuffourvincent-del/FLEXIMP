(() => {
  'use strict';
  const enc=new TextEncoder(), dec=new TextDecoder('utf-8',{fatal:true});
  const magicV1=enc.encode('YDTBACK1'), magicV2=enc.encode('YDTBACK2');
  const maxBytes=64*1024*1024, maxFile=112*1024*1024, maxPlain=112*1024*1024;
  const iterations=600000, hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
  async function key(pass,salt){
    const raw=await crypto.subtle.importKey('raw',enc.encode(pass),'PBKDF2',false,['deriveKey']);
    return crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations,hash:'SHA-256'},raw,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  }
  // Limit inflated size as well as the encrypted file size. Compression happens
  // locally before encryption; archives remain authenticated by AES-GCM.
  async function gzipTransform(input,mode,limit){
    const C=mode==='compress'?window.CompressionStream||globalThis.CompressionStream:window.DecompressionStream||globalThis.DecompressionStream;
    if(typeof C!=='function')throw Error('This browser does not support compressed backups. Use a current Chrome, Edge, Firefox or Safari.');
    const reader=new Blob([input]).stream().pipeThrough(new C('gzip')).getReader(), chunks=[];
    let total=0;
    try{
      while(true){const {done,value}=await reader.read();if(done)break;
        total+=value.byteLength;if(total>limit){await reader.cancel();throw Error('Backup exceeds the safe decompressed size limit.');}chunks.push(value);}
    }finally{reader.releaseLock();}
    return new Blob(chunks).arrayBuffer();
  }
  async function encrypt(payload,pass){
    const plaintext=enc.encode(JSON.stringify(payload));
    if(plaintext.byteLength>maxPlain)throw Error('Backup exceeds the safe browser size limit.');
    const compressed=await gzipTransform(plaintext,'compress',maxFile-52);
    const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12));
    const header=new Uint8Array(36);header.set(magicV2);header.set(salt,8);header.set(iv,24);
    const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:header},await key(pass,salt),compressed);
    return new Blob([header,encrypted],{type:'application/octet-stream'});
  }
  async function decrypt(blob,pass){
    if(blob.size<52||blob.size>maxFile)throw Error('Invalid or oversized backup file.');
    const buf=new Uint8Array(await blob.arrayBuffer()),header=buf.slice(0,36);
    const legacy=magicV1.every((b,i)=>header[i]===b),compressed=magicV2.every((b,i)=>header[i]===b);
    if(!legacy&&!compressed)throw Error('This is not a YDT encrypted recovery file.');
    let raw;
    try{raw=await crypto.subtle.decrypt({name:'AES-GCM',iv:header.slice(24),additionalData:header},await key(pass,header.slice(8,24)),buf.slice(36));}
    catch{throw Error('Wrong passphrase, or backup file damaged.');}
    if(compressed)raw=await gzipTransform(raw,'decompress',maxPlain);
    return JSON.parse(dec.decode(raw));
  }
  function base64(bytes){let s='';for(let i=0;i<bytes.length;i+=24576)s+=String.fromCharCode(...bytes.subarray(i,i+24576));return btoa(s);}
  function unbase64(s){if(typeof s!=='string')throw Error('Missing file content.');const a=atob(s);return Uint8Array.from(a,c=>c.charCodeAt(0));}
  const digest=async b=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',b)));
  async function verify(p,check=()=>{}){
    if(!p||p.format!=='ydt-recovery'||p.version!==1||!Array.isArray(p.orders)||!Array.isArray(p.documents)||!Array.isArray(p.audit)||!Array.isArray(p.suppliers)||!Array.isArray(p.files)||p.documents.length!==p.files.length||!Number.isSafeInteger(p.document_bytes)||p.document_bytes<0||p.document_bytes>maxBytes||p.documents.length>10000)throw Error('Invalid recovery manifest.');
    const ids=new Set(),files=new Map();let total=0;
    for(const f of p.files){if(!f||typeof f.id!=='string'||files.has(f.id))throw Error('Duplicate file in backup.');files.set(f.id,f);}
    for(const d of p.documents){
      check();const f=files.get(d.id);
      if(!f||ids.has(d.id)||!Number.isSafeInteger(d.size_bytes)||d.size_bytes<1||d.size_bytes>10485760)throw Error('Invalid document metadata.');
      ids.add(d.id);const bytes=unbase64(f.content);total+=bytes.length;
      if(total>maxBytes||bytes.length!==d.size_bytes||await digest(bytes)!==f.sha256)throw Error('Backup contains a missing or damaged document.');
    }
    if(total!==p.document_bytes)throw Error('Backup document size mismatch.');
    return {orders:p.orders.length,documents:p.documents.length,audit:p.audit.length,suppliers:p.suppliers.length,bytes:total};
  }
  // Expose pure functions only for synthetic local tests; no session/data access.
  window.YDT_BACKUP_CRYPTO={encrypt,decrypt,verify,digest,base64};
  const cloud=window.FLEXIMP_CLOUD, $=id=>document.getElementById(id), admin=$('team-dialog');
  if(!cloud||!admin)return;
  const button=document.createElement('button');button.type='button';button.className='mb-3 ml-2 rounded border border-slate-300 px-3 py-2 text-sm font-semibold';button.textContent='Backup & recovery';
  $('open-activity').after(button);
  const panel=document.createElement('dialog');panel.className='work-dialog rounded-xl border border-slate-200 bg-white p-5 shadow-xl backdrop:bg-slate-900/50';
  panel.setAttribute('aria-labelledby','ydt-backup-title');
  panel.innerHTML=`<div class="flex items-center justify-between gap-2"><h2 id="ydt-backup-title" class="text-lg font-bold">Secure backup &amp; recovery</h2><button id="ydt-backup-close" type="button" class="rounded border px-3 py-2">Close</button></div>
  <p class="my-3 text-sm">Export a complete snapshot of orders, finalized document versions (including archived files), supplier directory and order audit trail. Files are compressed and encrypted locally. Older YDT recovery files remain readable. Store the backup and its separate passphrase in your approved company storage. No password or account credentials are included.</p>
  <label class="block text-sm font-semibold" for="ydt-backup-pass">Recovery passphrase (at least 16 characters)</label><input id="ydt-backup-pass" type="password" autocomplete="new-password" maxlength="256" class="w-full rounded border p-2">
  <label class="mt-2 block text-sm font-semibold" for="ydt-backup-confirm">Confirm passphrase for export</label><input id="ydt-backup-confirm" type="password" autocomplete="new-password" maxlength="256" class="w-full rounded border p-2">
  <button id="ydt-backup-export" type="button" class="my-3 rounded bg-blue-700 px-3 py-2 text-sm font-semibold text-white">Download compressed backup</button>
  <div class="border-t pt-3"><label for="ydt-backup-file" class="text-sm font-semibold">Verify recovery file (read-only)</label><input id="ydt-backup-file" type="file" accept=".ydtbackup" class="my-2 block max-w-full text-sm"><button id="ydt-backup-preview" type="button" class="rounded border px-3 py-2 text-sm font-semibold">Verify &amp; preview</button></div>
  <p id="ydt-backup-message" role="status" aria-live="polite" class="mt-3 whitespace-pre-wrap text-sm"></p><p class="mt-2 text-xs text-slate-600">Browser backups support up to 64 MB of finalized documents. Unfinished uploads are excluded and reported. Preview validates the archive, not a live restore. An off-site automated backup and isolated restore require a separate protected destination.</p>`;
  document.body.append(panel);
  let busy=false, generation=0;
  const msg=s=>$('ydt-backup-message').textContent=s;
  const allowed=()=> $('role-label')?.textContent.trim().toLowerCase()==='admin'&&panel.open;
  function check(t){if(t!==generation||!allowed())throw Error('Backup cancelled.');}
  function reset(){generation++;busy=false;for(const id of ['ydt-backup-pass','ydt-backup-confirm','ydt-backup-file'])$(id).value='';msg('');$('ydt-backup-export').disabled=false;$('ydt-backup-preview').disabled=false;}
  button.onclick=()=>{if($('role-label')?.textContent.trim().toLowerCase()!=='admin')return;reset();panel.showModal();};
  $('ydt-backup-close').onclick=()=>panel.close(); panel.addEventListener('close',reset);
  new MutationObserver(()=>{if(panel.open&&!allowed())panel.close();}).observe($('role-label'),{childList:true,characterData:true,subtree:true});
  async function run(fn){
    if(busy||!allowed())return;busy=true;const t=++generation;
    $('ydt-backup-export').disabled=$('ydt-backup-preview').disabled=true;
    try{await fn(t);}catch(e){if(t===generation&&panel.open)msg(e?.message||'Recovery operation failed.');}
    finally{if(t===generation){busy=false;$('ydt-backup-export').disabled=$('ydt-backup-preview').disabled=false;$('ydt-backup-pass').value=$('ydt-backup-confirm').value='';}}
  }
  const must=async p=>{const {data,error}=await p;if(error)throw Error(error.message||'Cloud request failed.');return data;};
  $('ydt-backup-export').onclick=()=>void run(async t=>{
    const pass=$('ydt-backup-pass').value;if(pass.length<16||pass!==$('ydt-backup-confirm').value)throw Error('Enter matching recovery passphrases of at least 16 characters.');
    msg('Preparing Admin snapshot…');const manifest=await must(cloud.backupManifest());check(t);
    if(!manifest||!Array.isArray(manifest.documents)||manifest.document_bytes>maxBytes)throw Error('Snapshot is unavailable or exceeds the backup limit.');
    const files=[];
    for(const d of manifest.documents){check(t);msg('Reading protected document '+(files.length+1)+' of '+manifest.documents.length+'…');
      const blob=await must(cloud.documentDownload(d.object_path));check(t);
      if(!(blob instanceof Blob)||blob.size!==d.size_bytes)throw Error('Document missing or incomplete: '+d.filename);
      const bytes=new Uint8Array(await blob.arrayBuffer());files.push({id:d.id,sha256:await digest(bytes),content:base64(bytes)});
    }
    const p={...manifest,files}, verified=await verify(p,()=>check(t));msg('Compressing, encrypting and verifying archive…');
    const blob=await encrypt(p,pass);check(t);
    const recovered=await decrypt(blob,pass);await verify(recovered,()=>check(t));check(t);
    const state=await must(cloud.load());check(t);if(state?.role!=='admin')throw Error('Admin permission required.'); // Recheck role before delivery.
    const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='YDT-recovery-'+new Date().toISOString().replace(/[:.]/g,'-')+'.ydtbackup';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
    msg('Compressed and encrypted backup verified and downloaded ('+(blob.size/1048576).toFixed(2)+' MB): '+verified.orders+' orders, '+verified.documents+' documents, '+verified.audit+' audit events.'+(p.pending_count?' Unfinished uploads excluded: '+p.pending_count+'.':''));
  });
  $('ydt-backup-preview').onclick=()=>void run(async t=>{
    const file=$('ydt-backup-file').files[0],pass=$('ydt-backup-pass').value;if(!file||!pass)throw Error('Select a recovery file and enter its passphrase.');
    const state=await must(cloud.load());check(t);if(state?.role!=='admin')throw Error('Admin permission required.');
    msg('Decrypting and checking document hashes…');const p=await decrypt(file,pass), result=await verify(p,()=>check(t));check(t);
    const live=new Map(state.orders.map(o=>[o.id,JSON.stringify(o)])),back=new Map(p.orders.map(o=>[o.id,JSON.stringify(o)]));
    const absent=[...back.keys()].filter(k=>!live.has(k)).length, extra=[...live.keys()].filter(k=>!back.has(k)).length,changed=[...back.keys()].filter(k=>live.has(k)&&live.get(k)!==back.get(k)).length;
    msg('Valid encrypted recovery file — '+p.created_at+'\n'+result.orders+' orders; '+result.documents+' verified documents; '+result.audit+' audit events; '+result.suppliers+' suppliers.\nOrder comparison: '+absent+' missing from live; '+extra+' live only; '+changed+' potentially changed.\nNo live data was modified. Restore requires an isolated recovery environment.');
  });
})();
