(() => {
 'use strict';
 const types=['Purchase order','Proforma invoice','Commercial invoice','Packing list','Letter of credit','BL / AWB','Customs','Delivery','Other'];
 const fileTypes={pdf:'application/pdf',jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'};
 const maxBytes=10485760;
 const node=(tag,text,cls)=>{const el=document.createElement(tag); if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el;};
 const option=(value,text)=>{const el=node('option',text);el.value=value;return el;};
 const date=v=>v ? new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Indian/Antananarivo'}).format(new Date(v)) : '—';
 const size=v=>v>=1048576?(v/1048576).toFixed(1)+' MB':Math.max(1,Math.round(v/1024))+' KB';
 async function fileMime(file) {
  const ext=file.name.split('.').pop().toLowerCase(), mime=fileTypes[ext];
  if (!mime || file.size<1 || file.size>maxBytes || file.name.length>200 || /[\x00-\x1f\x7f/\\]/.test(file.name)) throw new Error('Select a PDF, JPG, PNG, XLSX or DOCX file (up to 10 MB).');
  const b=new Uint8Array(await file.slice(0,8).arrayBuffer());
  const isPdf=b[0]===37&&b[1]===80&&b[2]===68&&b[3]===70&&b[4]===45;
  const isJpeg=b[0]===255&&b[1]===216&&b[2]===255;
  const isPng=b[0]===137&&b[1]===80&&b[2]===78&&b[3]===71&&b[4]===13&&b[5]===10&&b[6]===26&&b[7]===10;
  const isZip=b[0]===80&&b[1]===75&&b[2]===3&&b[3]===4;
  if (!(ext==='pdf'?isPdf:ext==='jpg'||ext==='jpeg'?isJpeg:ext==='png'?isPng:isZip)) throw new Error('File contents do not match the selected file type.');
  return mime;
 }
 window.createYDTDocuments=({cloud,getOrders,getRole,getEpoch,onError})=>{
  const $=id=>document.getElementById(id), dialog=$('documents-dialog'), list=$('documents-list');
  const role=()=>getRole(), editor=()=>['admin','editor'].includes(role()), admin=()=>role()==='admin';
  let selected=null, previous=null, counts={}, offset=0, req=0, countReq=0, busy=false, next=false, countBusy=false, lastCount=0;
  const urls=new Set(), windows=new Set();
  const msg=t=>$('documents-message').textContent=t;
  function token(){return {epoch:getEpoch(),req};}
  function current(t){return !!role()&&t.epoch===getEpoch()&&t.req===req&&dialog.open;}
  const must=async p=>{const {data,error}=await p;if(error)throw new Error(error.message||'Request failed');return data;};
  const tell=e=>msg(e?.message||'Could not complete the request.');
  // The history switch includes superseded files for all members, and archived
  // files for Admin only. Text indexing is explicit, private, and optional.
  const historyLabel=$('documents-archive-label').querySelector('span');
  historyLabel.replaceChildren($('documents-archived'),document.createTextNode(' Include past versions (archived: Admin only)'));
  $('documents-search').placeholder='YPO / BL / supplier / filename / indexed text';
  const indexPanel=node('section',undefined,'my-3 rounded-lg border border-slate-200 p-3');
  const indexTitle=node('h3',undefined,'text-sm font-bold');
  const indexHint=node('p','Paste the document text or locally generated OCR here. The private index is searchable by YDT members; it is not an automatic or verified transcription. Saving replaces the previous search text.','doc-muted');
  const indexForm=node('form'), indexLabel=node('label','Searchable text (max 80,000 characters)');
  const indexText=node('textarea');indexText.maxLength=80000;indexText.rows=6;indexText.className='w-full border rounded p-2';indexLabel.append(indexText);
  const indexSave=node('button','Save search text','doc-primary');indexSave.type='submit';
  const indexCancel=node('button','Cancel');indexCancel.type='button';
  indexForm.append(indexLabel,indexSave,indexCancel);indexPanel.append(indexTitle,indexHint,indexForm);
  list.before(indexPanel);indexPanel.hidden=true;let indexing=null;
  function clearIndex(){indexPanel.hidden=true;indexing=null;indexText.value='';}
  indexCancel.addEventListener('click',clearIndex);
  function startIndex(d){
   if(!editor()||busy||!dialog.open||!cloud.documentIndex||d.is_current!==true)return;
   indexing=d;indexTitle.textContent='Index '+d.filename+' · v'+d.version;indexText.value='';
   indexPanel.hidden=false;indexText.focus();
  }
  indexForm.addEventListener('submit',async e=>{
   e.preventDefault();if(!editor()||busy||!dialog.open||!indexing)return;
   const d=indexing,text=indexText.value;
   if(!window.confirm(text.trim()?'Save replacement search text for '+d.filename+'?':'Clear indexed search text for '+d.filename+'?'))return;
   const t=token();busy=true;buttons();
   try{const done=await must(cloud.documentIndex(d.id,text));if(!done)throw new Error('The document is no longer current. Refresh and review.');
    if(current(t)){clearIndex();busy=false;void load();}
   }catch(e){if(current(t))tell(e);}
   finally{if(current(t)){busy=false;buttons();}}
  });
  for(const t of types){$('documents-filter').append(option(t,t));$('document-category').append(option(t,t));}
  function ordersOptions(){
   const sel=$('document-order'), old=selected||sel.value;
   sel.replaceChildren(option('','Select an order'));
   for(const o of getOrders())sel.append(option(o.id,o.ypo+' · '+o.supplier));
   sel.value=getOrders().some(o=>o.id===old)?old:'';
   sel.disabled=!!selected||!!previous; shipmentsOptions();
  }
  function shipmentsOptions(){
   const sel=$('document-shipment'), old=sel.value, o=getOrders().find(o=>o.id===$('document-order').value);
   sel.replaceChildren(option('','Order level'));
   for(const leg of o?.split?.legs||[])sel.append(option(leg.id,leg.ref+' · '+leg.mode));
   if([...sel.options].some(o=>o.value===old))sel.value=old;
   sel.disabled=!!previous;
  }
  function resetVersion(){
   previous=null;$('document-version-label').hidden=true;$('document-cancel-version').hidden=true;
   $('document-order').disabled=!!selected;$('document-category').disabled=false;$('document-shipment').disabled=false;
  }
  function close(){
   req++;busy=false;next=false;clearIndex();resetVersion();$('documents-upload-form').reset();$('documents-search-form').reset();
   $('documents-archived').checked=false;list.replaceChildren();$('documents-checks').replaceChildren();msg('');
   if(dialog.open)dialog.close();selected=null;
  }
  function clear(){
   close();countReq++;counts={};lastCount=0;countBusy=false;
   for(const w of windows)try{w.close();}catch{}windows.clear();
   for(const u of urls)URL.revokeObjectURL(u);urls.clear();paintCounts();
  }
  function paintCounts(){for(const btn of document.querySelectorAll('[data-action="documents"]')){
   const n=Object.hasOwn(counts,btn.dataset.id)?counts[btn.dataset.id]:null;
   btn.textContent=n===null?'Documents':'Documents ('+n+')';
  }}
  async function refreshCounts(force=false){
   if(!role()||!cloud||countBusy||(!force&&Date.now()-lastCount<20000))return;
   countBusy=true;lastCount=Date.now();const t=++countReq,e=getEpoch();
   try{const data=await must(cloud.documentCounts());if(t!==countReq||e!==getEpoch()||!role())return;
    counts=Object.fromEntries(getOrders().map(o=>[o.id,Number(Object.hasOwn(data||{},o.id)?data[o.id]:0)||0]));paintCounts();
   }catch{}finally{if(t===countReq)countBusy=false;}
  }
  function buttons(){ $('document-upload').disabled=busy; $('documents-refresh').disabled=busy; $('documents-more').hidden=!next; $('documents-more').disabled=busy;indexSave.disabled=busy;indexText.disabled=busy;indexCancel.disabled=busy; }
  async function checklist(t){
   $('documents-checklist').hidden=!selected;
   if(!selected)return;
   const id=selected;
   try{const c=await must(cloud.documentChecklist(id));if(!current(t)||selected!==id)return;
    const order=getOrders().find(o=>o.id===id);
    const split=c.split_order===true||!!order?.split;
    const checks=types.filter(x=>x!=='Other'&&(!split||x!=='BL / AWB')).map(x=>node('span',(c[x]?'✓ ':'○ ')+x+(c[x]?' ('+c[x]+')':''),'doc-check'+(c[x]?' present':'')));
    if(split){
     const legs=c.shipment_checks;
     if(!Array.isArray(legs))checks.push(node('p','Per-shipment transport checklist unavailable.','doc-muted'));
     else if(!legs.length)checks.push(node('span','○ BL / AWB — no shipment scheduled','doc-check'));
     else for(const l of legs){
      const mode=String(l.mode||'').toUpperCase(), kind=mode==='AIR'?'AWB':mode==='SEA'?'BL':'BL / AWB';
      const label=kind+' · '+(l.ref||l.id||'Shipment');
      checks.push(node('span',(l.count?'✓ ':'○ ')+label+(l.count?' ('+l.count+')':''),'doc-check'+(l.count?' present':'')));
     }
     if(c.unlinked_transport>0)checks.push(node('p',c.unlinked_transport+' transport document(s) not linked to a current shipment; review links.','doc-muted'));
    }
    $('documents-checks').replaceChildren(...checks);
   }catch{if(current(t))$('documents-checks').replaceChildren(node('p','Checklist unavailable.','doc-muted'));}
  }
  function startVersion(d){
   if(!editor()||busy||d.is_current!==true||d.shipment_needs_review||!getOrders().some(o=>o.id===d.order_id))return;
   previous=d;$('documents-upload-box').open=true;$('document-order').value=d.order_id;shipmentsOptions();
   $('document-shipment').value=d.shipment_id||'';$('document-shipment').disabled=true;
   $('document-order').disabled=true;$('document-category').value=d.category;$('document-category').disabled=true;
   $('document-reference').value=d.reference||'';$('document-file').value='';
   $('document-version-label').textContent='New immutable version of '+d.filename+' · v'+d.version;
   $('document-version-label').hidden=false;$('document-cancel-version').hidden=false;
   $('document-file').focus();
  }
  function action(label,fn,cls){const b=node('button',label,cls);b.type='button';b.addEventListener('click',fn);return b;}
  function render(d){
   const row=node('article',undefined,'doc-row');
   const left=node('div'),data=node('div'),acts=node('div');
   const title=node('strong',d.filename);left.append(title,node('p',d.category+' · v'+d.version+' · '+size(d.size_bytes),'doc-muted'));
   left.append(node('p',d.status==='pending'?'Upload unfinished':d.status==='archived'?'Archived':d.is_current===true?'Current version':'Past version','doc-muted'));
   if(d.status==='active')left.append(node('p',d.has_search_text?'Search text indexed':'Not text-indexed','doc-muted'));
   data.append(node('strong',d.order_ref),node('p',d.supplier,'doc-muted'),node('p',d.shipment_id?'Shipment: '+(d.shipment_current_ref||d.shipment_ref||d.shipment_id):'Order level','doc-muted'));
   if(d.shipment_needs_review)data.append(node('p','Shipment link no longer exists — review manually.','doc-muted'));
   else if(d.shipment_ref&&d.shipment_current_ref&&d.shipment_ref!==d.shipment_current_ref)data.append(node('p','Original shipment ref: '+d.shipment_ref,'doc-muted'));
   if(d.reference)data.append(node('p','Ref: '+d.reference,'doc-muted'));
   data.append(node('p','By '+d.created_email+' · '+date(d.uploaded_at||d.created_at),'doc-muted'));
   if(d.archived_at)data.append(node('p','Archived by '+d.archived_email+' · '+date(d.archived_at),'doc-muted'));
   if(d.status==='active'||d.status==='archived'){
    if(d.mime==='application/pdf'||d.mime.startsWith('image/'))acts.append(action('Open',()=>void download(d,true),'doc-primary'));
    acts.append(action('Download',()=>void download(d,false)));
    if(editor()&&d.is_current===true&&!d.shipment_needs_review)acts.append(action('New version',()=>startVersion(d)));
    if(editor()&&d.is_current===true&&cloud.documentIndex)acts.append(action(d.has_search_text?'Replace search text':'Index text',()=>startIndex(d)));
    if(admin()&&d.status==='active')acts.append(action('Archive',()=>void archive(d)));
   }else if(d.status==='pending'&&editor()){
    acts.append(action('Finish upload',()=>void finishPending(d)),action('Cancel unfinished',()=>void cancelPending(d)));
   }
   row.append(left,data,acts);list.append(row);
  }
  async function load(append=false){
   if(!role()||!dialog.open||busy)return;
   const t={epoch:getEpoch(),req:++req};busy=true;buttons();
   if(!append){offset=0;list.replaceChildren();next=false;}msg('Loading documents…');
   try{
    const rows=await must(cloud.documents({p_order:selected,p_query:$('documents-search').value.trim(),p_category:$('documents-filter').value,p_archive:$('documents-archived').checked,p_offset:offset}));
    if(!current(t))return;
    if(!Array.isArray(rows))throw new Error('Invalid document list response.');
    const page=rows.slice(0,100);for(const d of page)render(d);
    offset+=page.length;next=rows.length>100;
    msg(offset?offset+' result'+(offset===1?'':'s')+(next?' · more available':''):'No documents found.');
    void checklist(t);
   }catch(e){if(current(t))tell(e);}
   finally{if(current(t)){busy=false;buttons();}}
  }
  function open(id=null){
   if(!role()||!cloud)return;
   if(dialog.open)close();
   selected=id;resetVersion();ordersOptions();$('documents-title').textContent=id?'Documents — '+(getOrders().find(o=>o.id===id)?.ypo||'Order'):'YDT Document Center';
   $('documents-upload-box').hidden=!editor();$('documents-upload-box').open=false;
   $('documents-archive-label').hidden=false;$('documents-checklist').hidden=!id;
   dialog.showModal();void load();void refreshCounts();
  }
  async function download(d,preview){
   if(!role()||busy||!dialog.open)return;
   const t=token();let win=null;
   if(preview){win=window.open('about:blank','_blank');if(win){win.opener=null;windows.add(win);}else{msg('Pop-up blocked. Downloading the document instead.');}}
   busy=true;buttons();
   try{
    const blob=await must(cloud.documentDownload(d.object_path));
    if(!current(t)||!(blob instanceof Blob)){if(win)win.close();return;}
    // Use only the stored, allowlisted MIME; never open HTML or Office files in the app.
    const previewable=['application/pdf','image/jpeg','image/png'].includes(d.mime);
    const typed=new Blob([blob],{type:previewable?d.mime:'application/octet-stream'});
    const url=URL.createObjectURL(typed);urls.add(url);
    if(win&&previewable)win.location.href=url;
    else {if(win)win.close();const a=node('a');a.href=url;a.download=d.filename;a.rel='noopener';document.body.append(a);a.click();a.remove();}
    setTimeout(()=>{URL.revokeObjectURL(url);urls.delete(url);},300000);
    msg('Document opened or downloaded.');
   }catch(e){if(win)win.close();if(current(t))tell(e);}
   finally{if(current(t)){busy=false;buttons();}}
  }
  async function upload(ev){
   ev.preventDefault();if(!editor()||busy||!dialog.open)return;
   const t=token(),file=$('document-file').files[0],order=$('document-order').value;
   if(!file||!order)return;
   let reserved=null,completed=false;busy=true;buttons();msg('Uploading private document…');
   try{
    const mime=await fileMime(file);if(!current(t))return;
    reserved=await must(cloud.documentBegin({p_order:order,p_shipment:$('document-shipment').value||null,p_category:$('document-category').value,p_reference:$('document-reference').value,p_filename:file.name,p_mime:mime,p_size:file.size,p_previous:previous?.id||null}));
    if(!current(t))return;
    await must(cloud.documentUpload(reserved.path,file,mime));if(!current(t))return;
    await must(cloud.documentFinish(reserved.id));completed=true;
    if(!current(t))return;
    resetVersion();$('documents-upload-form').reset();ordersOptions();$('documents-upload-box').open=false;
   }catch(e){
    if(current(t)){if(reserved)try{await cloud.documentCancel(reserved.id);}catch{} if(current(t))tell(new Error('Upload not completed. '+e.message+' Use Refresh to retry any unfinished upload.'));}
   }finally{if(current(t)){busy=false;buttons();if(completed){void load();void refreshCounts(true);window.dispatchEvent(new Event('ydt-documents-changed'));}}}
  }
  async function finishPending(d){
   if(!editor()||busy)return;const t=token();busy=true;buttons();
   try{await must(cloud.documentFinish(d.id));if(current(t)){busy=false;void load();void refreshCounts(true);window.dispatchEvent(new Event('ydt-documents-changed'));}}
   catch(e){if(current(t))tell(e);}
   finally{if(current(t)){busy=false;buttons();}}
  }
  async function cancelPending(d){
   if(!editor()||busy)return;const t=token();busy=true;buttons();
   try{const done=await must(cloud.documentCancel(d.id));if(!done)throw new Error('A file may already exist. Use Finish upload, or ask Admin to review.');if(current(t)){busy=false;void load();}}
   catch(e){if(current(t))tell(e);}
   finally{if(current(t)){busy=false;buttons();}}
  }
  async function archive(d){
   if(!admin()||busy||!window.confirm('Archive '+d.filename+' v'+d.version+'? The original will be retained in Admin history.'))return;
   const t=token();busy=true;buttons();
   try{await must(cloud.documentArchive(d.id));if(current(t)){busy=false;void load();void refreshCounts(true);window.dispatchEvent(new Event('ydt-documents-changed'));}}
   catch(e){if(current(t))tell(e);}
   finally{if(current(t)){busy=false;buttons();}}
  }
  $('open-documents').addEventListener('click',()=>open());
  $('documents-close').addEventListener('click',close);
  dialog.addEventListener('cancel',e=>{e.preventDefault();close();});
  $('documents-search-form').addEventListener('submit',e=>{e.preventDefault();void load();});
  $('documents-filter').addEventListener('change',()=>void load());
  $('documents-refresh').addEventListener('click',()=>void load());
  $('documents-archived').addEventListener('change',()=>void load());
  $('documents-more').addEventListener('click',()=>void load(true));
  $('documents-upload-form').addEventListener('submit',upload);
  $('document-order').addEventListener('change',shipmentsOptions);
  $('document-cancel-version').addEventListener('click',()=>{resetVersion();$('documents-upload-form').reset();ordersOptions();});
  return {open,clear,paintCounts,refreshCounts};
 };
})();

