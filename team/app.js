    (function () {
      const EXEMPTION_RULES = {
        'No Delay': { type: 'fixed', options: [0], defaultDays: 0 },
        'Supplier Production Delay': { type: 'free', defaultDays: 5 },
        'Vessel Delay': { type: 'select', options: [5, 7, 12], defaultDays: 5 },
        'Flight Delay': { type: 'select', options: [1, 2, 3], defaultDays: 2 },
        'Port / Customs Congestion': { type: 'fixed', options: [5], defaultDays: 5 },
        'Missing / Late Docs': { type: 'fixed', options: [5], defaultDays: 5 },
        'Payment / L/C Hold': { type: 'free', defaultDays: 5 },
        'Bad Weather': { type: 'select', options: [2, 3, 4], defaultDays: 3 }
      };
      const TRANSIT_DAYS = { CN: 38, MU: 3, IT: 42, UK: 40, IN: 35 };

      const CARRIERS_BY_MODE = {
        SEA: ['MSC', 'MSK', 'CMA', 'PIL', 'UAFL'],
        AIR: ['AF', 'MK', 'TK', 'EK', 'ET', 'SS', 'UU', 'KE', '4Z'],
        COU: ['DHL', 'FedEx', 'UPS', 'TNT']
      };
      const cloud = window.FLEXIMP_CLOUD;
      // GoTrue keeps the verified work address; routine sign-in takes only a username.
      const usernameMatch = /^(accord:)?([a-z0-9][a-z0-9._-]{0,63})$/;
      function emailForUsername(input) {
        const match = input.trim().toLowerCase().match(usernameMatch);
        return match ? match[2] + (match[1] ? '@accord-knits.com' : '@flexknit.com') : null;
      }
      function usernameForEmail(email) {
        if (email.endsWith('@flexknit.com')) return email.slice(0,-13);
        if (email.endsWith('@accord-knits.com')) return 'accord:' + email.slice(0,-17);
        return '';
      }
      // The live team UI must remain compatible with the original database until the
      // separately approved SQL / Edge Function rollout succeeds.
      const teamAdditions = window.FLEXIMP_CONFIG?.teamAdditions === true;
      if (teamAdditions) {
        for (const el of document.querySelectorAll('[data-team-addition]')) el.hidden = false;
        document.querySelector('[data-team-legacy]').classList.add('hidden');
      }
      const byId = id => document.getElementById(id);
      const isAdmin = () => cloudRole === 'admin';
      const mayEdit = () => (cloudRole === 'admin' || cloudRole === 'editor') && !saving && cloudRevision !== null;
      const syncStatus = message => { byId('sync-status').textContent = message; };
      let activeUser = null, epoch = 0, writeSeq = 0, pullId = 0, pullInProgress = false;
      let mfaReady = false, mfaRequest = 0, mfaBusy = false;
      let securityRequest = 0, securityBusy = false, pendingFactor = null;
      let cloudRole = null, cloudRevision = null, saving = false, modalRevision = null;
      let unsavedOrders = null;
      let supplierDirectory = [];
      let orders = [], historyRequest = 0, inviteRequest = 0, inviting = false, inviteReady = false;
      let attentionDate = '';
      let transportSummary = null, transportReq = 0, transportBusy = false, transportCheckedAt = 0;
      let splitDraft = null, splitDirty = false;
      const splitKg = new Intl.NumberFormat('en', {maximumFractionDigits:3});
      const kg = grams => splitKg.format(grams / 1000) + ' kg';
      function grams(input) {
        const v = String(input).trim();
        if (!/^\d{1,9}(?:[.,]\d{1,3})?$/.test(v)) throw Error('Enter kg without thousands separators, with up to three decimal places.');
        const [whole, fraction = ''] = v.split(/[.,]/);
        return Number(whole) * 1000 + Number(fraction.padEnd(3,'0'));
      }
      function balance(split) {
        const shipped = split.legs.reduce((n, leg) => n + leg.shippedGrams, 0);
        const received = split.legs.reduce((n, leg) => n + leg.receivedGrams, 0);
        return {shipped, received, open:split.orderedGrams - received, unshipped:split.orderedGrams - shipped};
      }
      function validateSplit(split) {
        if (!split || !Number.isSafeInteger(split.orderedGrams) || split.orderedGrams < 1 ||
            split.orderedGrams > 999999999999 || !Array.isArray(split.legs) || split.legs.length > 20) throw Error('Enter a positive ordered weight and no more than 20 shipments.');
        const ids = new Set();
        for (const leg of split.legs) {
          if (!leg || typeof leg.id !== 'string' || !/^[a-z0-9-]{1,64}$/.test(leg.id) || ids.has(leg.id) ||
              typeof leg.ref !== 'string' || !leg.ref.trim() || leg.ref.length > 80 ||
              !['SEA','AIR','COU'].includes(leg.mode)) throw Error('Each shipment needs a reference and a transport mode.');
          ids.add(leg.id);
          for (const value of [leg.shippedGrams,leg.receivedGrams]) {
            if (!Number.isSafeInteger(value) || value < 0 || value > 999999999999) throw Error('Enter a valid shipment weight.');
          }
          if (leg.receivedGrams > leg.shippedGrams) throw Error(leg.ref + ': received cannot exceed shipped.');
          for (const date of [leg.etd,leg.eta]) {
            if (typeof date !== 'string' || (date && date < '0001-01-01') || importDate(date) !== date) throw Error('Enter a valid shipment date.');
          }
          if (leg.etd && leg.eta && leg.etd > leg.eta) throw Error(leg.ref + ': ETA cannot be before ETD.');
        }
        if (balance(split).unshipped < 0) throw Error('Total shipped exceeds the order weight.');
        return split;
      }
      function shipmentStatus(order) {
        if (!order.split) return order.status;
        const b = balance(order.split);
        return b.open === 0 ? 'Delivered' : b.received > 0 ? 'Part delivered' :
          b.shipped > 0 ? 'In Transit' : 'Awaiting shipment';
      }
      const workDateFormatter = new Intl.DateTimeFormat('en', {
        timeZone: 'Indian/Antananarivo', year: 'numeric', month: '2-digit', day: '2-digit'
      });
      function workDate() {
        const parts = Object.fromEntries(workDateFormatter.formatToParts(new Date()).map(p => [p.type, p.value]));
        return [parts.year, parts.month, parts.day].join('-');
      }

      const validMilestone = value => { try { return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && importDate(value) === value; } catch { return false; } };
      function attention(order, today) {
        const delivered = shipmentStatus(order) === 'Delivered';
        const openLegs = order.split ? order.split.legs.filter(leg => !leg.shippedGrams || leg.receivedGrams < leg.shippedGrams) : [];
        const unshipped = !delivered && (order.split ? balance(order.split).unshipped > 0 : order.status === 'In Production');
        const milestones = delivered ? [] : [
          ['In House', order.inHouse],
          ...(order.split ? openLegs.flatMap(leg =>
            leg.shippedGrams ? [['ETA', leg.eta]] : [['ETD', leg.etd], ['ETA', leg.eta]]) :
            [...(order.status === 'In Production' ? [['ETD', order.etd]] : []), ['ETA', order.eta]])
        ];
        const dates = milestones.map(([,date]) => date).filter(validMilestone);
        const dueBy = addDays(today,7);
        const summary = transportSummary && Object.hasOwn(transportSummary,order.id) ? transportSummary[order.id] : null;
        return {
          late: dates.some(date => date < today),
          due: dates.some(date => date >= today && date <= dueBy) || (unshipped && validMilestone(order.readyDate) && order.readyDate >= today && order.readyDate <= dueBy),
          // Ready Date is a supplier target, not a receipt-confirmation field.
          ready: unshipped && validMilestone(order.readyDate) && order.readyDate < today,
          unplanned: !delivered && (order.split ?
            (balance(order.split).unshipped > 0 && !openLegs.some(leg => leg.shippedGrams === 0)) ||
            openLegs.some(leg => (!leg.shippedGrams && !validMilestone(leg.etd)) || !validMilestone(leg.eta)) :
            (order.status === 'In Production' && !validMilestone(order.etd)) || !validMilestone(order.eta)),
          docs: Boolean(summary?.missingTransport) && (order.split ? order.split.legs.length > 0 :
            order.status !== 'In Production' || (validMilestone(order.etd) && order.etd <= today)),
          unpaid: order.paid === 'Pending',
          missing: teamAdditions && !delivered && (!String(order.followUpOwner ?? '').trim() || !String(order.nextAction ?? '').trim()),
          origin: !delivered && !String(order.origin ?? '').trim()
        };
      }
      const attentionLabels = {late:'Overdue',due:'Due in 7 days',ready:'Ready date passed – confirm',unplanned:'Schedule missing',docs:'BL/AWB not filed',unpaid:'Unpaid',missing:'Follow-up missing',origin:'Origin unknown'};
      const dashboardKeys = ['late','due','ready','unplanned','docs','unpaid','missing','origin'];
      function clearTransportSummary() {
        transportReq++;
        transportSummary=null;
        transportBusy=false;
        transportCheckedAt=0;
      }
      async function refreshTransportSummary(force=false) {
        if (!cloudRole || !cloud?.documentTransportSummary || transportBusy ||
          (!force && transportCheckedAt && Date.now()-transportCheckedAt<14000)) return;
        const ticket=epoch, rev=cloudRevision, role=cloudRole, request=++transportReq;
        transportBusy=true; transportCheckedAt=Date.now();
        try {
          const {data,error}=await cloud.documentTransportSummary();
          if (ticket!==epoch || rev!==cloudRevision || role!==cloudRole || request!==transportReq) return;
          if (error || !data || Array.isArray(data) || typeof data!=='object') throw Error('Document status unavailable');
          const changed=JSON.stringify(transportSummary)!==JSON.stringify(data);
          transportSummary=data;
          if (changed) {
            renderDashboard(workDate());
            if (!byId('orders-tbody').contains(document.activeElement)) renderTable();
          }
        } catch {
          if (ticket===epoch && rev===cloudRevision && role===cloudRole && request===transportReq) {
            transportSummary=null;
            if(byId('filter-attention').value==='docs') byId('filter-attention').value='all';
            renderDashboard(workDate());
            if (!byId('orders-tbody').contains(document.activeElement)) renderTable();
          }
        } finally {
          if (request===transportReq) transportBusy=false;
        }
      }
      function renderDashboard(today) {
        const flags=orders.map(order=>attention(order,today));
        const counts=Object.fromEntries(dashboardKeys.map(key=>[key,flags.filter(f=>f[key]).length]));
        const total=flags.filter(f=>Object.values(f).some(Boolean)).length;
        byId('attention-count').textContent=total?'('+total+')':'';
        const filtered=byId('filter-attention').value;
        for(const button of byId('dashboard-grid').querySelectorAll('[data-attention-filter]')) {
          const key=button.dataset.attentionFilter;
          const available=key!=='docs'||Boolean(transportSummary);
          button.disabled=!available;
          button.setAttribute('aria-pressed',String(key===filtered));
          button.querySelector('strong').textContent=available?String(counts[key]??0):'—';
        }
        const tracked=orders.filter(x=>Boolean(x.split)), pending=tracked.reduce((sum,x)=>sum+balance(x.split).open,0);
        byId('dashboard-outstanding').textContent=tracked.length?kg(pending):'—';
        byId('dashboard-outstanding-note').textContent=tracked.length?tracked.length+' order(s) with weight tracking':'No orders with weight tracking';
        byId('dashboard-doc-note').textContent=transportSummary?'Document receipt only; not release or clearance.':'Document status unavailable; no assumption made.';
        byId('filter-attention').querySelector('[value="docs"]').disabled=!transportSummary;
      }
      byId('dashboard-grid').addEventListener('click',event=>{
        const button=event.target.closest('[data-attention-filter]');
        if (!button || button.disabled || !cloudRole) return;
        const filter=byId('filter-attention');
        filter.value=filter.value===button.dataset.attentionFilter?'all':button.dataset.attentionFilter;
        renderTable();
      });
      window.addEventListener('ydt-documents-changed',()=>void refreshTransportSummary(true));

      function controls() {
        byId('role-label').textContent = cloudRole ? cloudRole[0].toUpperCase() + cloudRole.slice(1) : '';
        byId('open-team').classList.toggle('hidden', !isAdmin());
        byId('open-security').classList.toggle('hidden', !isAdmin());
        if (!isAdmin() && byId('security-dialog').open) closeSecurity(true);
        if (!isAdmin()) byId('open-notifications').classList.add('hidden');
        if (!isAdmin() && byId('activity-dialog').open) {
          byId('activity-dialog').close();
          clearActivity();
        }
        byId('btn-restore').classList.toggle('hidden', !isAdmin());
        byId('btn-restore').disabled = !mayEdit();
        byId('btn-migrate').classList.toggle('hidden', !isAdmin() || cloudRevision !== 0 || orders.length !== 0);
        byId('btn-migrate').disabled = !mayEdit();
        byId('save-recovery').classList.toggle('hidden', !unsavedOrders);
        for (const id of ['btn-add-import', 'btn-import-xlsx']) {
          byId(id).classList.toggle('hidden', cloudRole === 'viewer');
          byId(id).disabled = !mayEdit();
        }
        for (const el of byId('orders-tbody').querySelectorAll('[data-action]')) {
          el.disabled = ['history','split','documents'].includes(el.dataset.action) ? !cloudRole : !mayEdit();
          if (el.dataset.action === 'delete') el.hidden = !isAdmin();
        }
        byId('order-form').querySelector('[type=submit]').disabled = !mayEdit();
        if (!isAdmin() && byId('team-dialog').open) {
          byId('team-dialog').close();
          clearInvitations();
        }
        byId('send-invite').disabled = !isAdmin() || !inviteReady || inviting;
        if (splitDraft) updateSplitControls();
      }

      function applyState(state) {
        if (!state || !['admin','editor','viewer'].includes(state.role) ||
            !Number.isInteger(state.revision) || !Array.isArray(state.orders)) {
          throw new Error('Invalid workspace response');
        }
        const today = workDate();
        const wasAdmin = isAdmin();
        const previousRole = cloudRole;
        const suppliedNames = Array.isArray(state.supplier_names) ? state.supplier_names : supplierDirectory;
        const nextNames = suppliedNames.filter(x => typeof x === 'string' && x.trim() && x.length <= 256);
        const suppliersChanged = nextNames.length !== supplierDirectory.length ||
          nextNames.some((name, i) => name !== supplierDirectory[i]);
        supplierDirectory = nextNames;
        const changed = suppliersChanged || cloudRevision !== state.revision || cloudRole !== state.role || attentionDate !== today;
        if (cloudRevision !== state.revision || cloudRole !== state.role) {
          clearTransportSummary();
          if (byId('filter-attention').value==='docs') byId('filter-attention').value='all';
        }
        attentionDate = today;
        cloudRole = state.role;
        cloudRevision = state.revision;
        orders = state.orders;
        if (changed) renderAll();
        if (previousRole && previousRole !== cloudRole) window.YDT_DOCUMENTS?.clear();
        window.YDT_DOCUMENTS?.refreshCounts();
        void refreshTransportSummary();
        controls();
        byId('workspace').classList.remove('hidden');
        byId('sign-in-screen').classList.add('hidden');
        syncStatus('Synced · revision ' + cloudRevision + (cloudRole === 'viewer' ? ' · read only' : ''));
        if (isAdmin()) void loadNotifications();
        else if (wasAdmin) clearNotifications();
      }

      function lockWorkspace(message) {
        window.YDT_DOCUMENTS?.clear();
        cloudRole = null;
        cloudRevision = null;
        clearTransportSummary();
        orders = [];
        supplierDirectory = [];
        unsavedOrders = null;
        byId('filter-attention').value = 'all';
        renderAll(); // Remove signed-in data from the page when access ends.
        controls();
        closeModal();
        byId('order-form').reset();
        byId('team-form').reset();
        clearInvitations();
        clearHistory();
        byId('team-list').replaceChildren();
        byId('filter-search').value = '';
        byId('workspace').classList.add('hidden');
        byId('sign-in-screen').classList.remove('hidden');
        byId('sign-in-form').classList.toggle('hidden', Boolean(activeUser));
        byId('login-password').value = '';
        byId('staff-form').reset();
        byId('staff-message').textContent = '';
        if (byId('password-dialog').open) byId('password-dialog').close();
        byId('password-form').reset();
        clearActivity();
        clearNotifications();
        byId('mfa-sign-in-form').classList.add('hidden');
        byId('mfa-sign-in-form').reset();
        byId('mfa-factor-select').replaceChildren();
        byId('mfa-check-retry').classList.add('hidden');
        byId('sign-out-gate').classList.toggle('hidden', !activeUser);
        byId('session-message').textContent = message;
      }

      async function pullOrders(force = false) {
        if (!activeUser || !mfaReady || saving || pullInProgress ||
            (!force && (!byId('order-modal').classList.contains('hidden') || byId('orders-tbody').contains(document.activeElement)))) return;
        const ticket = epoch;
        const sequence = writeSeq;
        const currentPull = ++pullId;
        pullInProgress = true;
        try {
          const {data, error} = await cloud.load();
          if (ticket !== epoch || sequence !== writeSeq) return;
          if (error?.code === '42501') {
            lockWorkspace('This account has no YDT role. Ask your administrator for access.');
            return;
          }
          if (error) throw error;
          applyState(data);
        } catch {
          if (ticket !== epoch || sequence !== writeSeq) return;
          if (cloudRevision === null) lockWorkspace('Could not load YDT. Check your connection, or try signing in again.');
          else syncStatus('Connection unavailable · showing the last synced orders');
        } finally {
          if (ticket === epoch && currentPull === pullId) pullInProgress = false;
        }
      }

      async function replaceOrders(nextOrders, expected = cloudRevision) {
        if (!mayEdit()) return false;
        if (expected !== cloudRevision) {
          showToast('This edit is from an older revision. Reopen the order and review before saving.');
          return false;
        }
        const ticket = epoch;
        writeSeq += 1;
        saving = true;
        controls();
        syncStatus('Saving to cloud…');
        let reopen = false;
        try {
          const {data, error} = await cloud.save(expected, nextOrders);
          if (ticket !== epoch) return false;
          if (error) {
            reopen = error.code === '40001' || error.code === '42501';
            if (error.code !== '42501') unsavedOrders = structuredClone(nextOrders);
            showToast(error.code === '40001'
              ? 'Another user saved first. Your changes were not applied; download the unsaved copy if needed.'
              : error.code === '42501' ? 'Your account is not allowed to make this change.'
              : error.code === '22023' ? 'Orders failed validation. Check YPO references, suppliers and workspace limits.'
              : 'Save not confirmed. Refresh before retrying.');
            syncStatus('Save not confirmed · refresh before retrying');
            return false;
          }
          applyState(data);
          return true;
        } catch {
          if (ticket === epoch) {
            unsavedOrders = structuredClone(nextOrders);
            syncStatus('Save not confirmed · refresh before retrying');
            showToast('Save not confirmed. Your edit can be downloaded.');
          }
          return false;
        } finally {
          if (ticket === epoch) {
            saving = false;
            if (reopen) {
              // Invalidate any outstanding pull so a conflict always gets a fresh one.
              pullInProgress = false;
              void pullOrders(true);
            }
            controls();
          }
        }
      }

      async function loadTeam() {
        const ticket = epoch;
        const list = byId('team-list');
        const message = byId('team-message');
        try {
          const {data, error} = await cloud.members();
          if (ticket !== epoch || !isAdmin()) return;
          if (error) throw error;
          list.replaceChildren();
          for (const member of data) {
            const row = document.createElement('li');
            row.className = 'flex flex-wrap items-center justify-between gap-2 py-2';
            const label = document.createElement('span');
            label.textContent = member.email + ' · ' + member.role + (member.self ? ' (you)' : '') +
              (usernameForEmail(member.email) ? ' · username: ' + usernameForEmail(member.email) : '');
            row.append(label);
            if (!member.self) {
              const button = document.createElement('button');
              button.className = 'font-semibold text-blue-700 underline';
              button.type = 'button';
              button.textContent = 'Change';
              button.addEventListener('click', () => {
                byId('member-email').value = member.email;
                byId('member-role').value = member.role;
                byId('member-role').focus();
              });
              row.append(button);
            }
            list.append(row);
          }
        } catch {
          if (ticket === epoch) message.textContent = 'Could not load the access list.';
        }
      }

      const historyLabels = {
        etd: 'Departure date', baseEta: 'Original arrival date', eta: 'Arrival date', inHouse: 'In-house date',
        exemption: 'Delay reason', delayDays: 'Delay days', status: 'Shipment status',
        paid: 'Payment status', followUpOwner: 'Follow-up owner', nextAction: 'Next action',
        ypo: 'YPO reference', focus: 'FOCUS reference', supplier: 'Supplier', origin: 'Origin',
        payment: 'Mode of payment', mode: 'Shipment mode', readyDate: 'Ready date',
        carrier: 'Carrier', buyer: 'Buyer', usd: 'Invoice value (USD)', shipmentAmounts: 'Split quantities', shipmentDates: 'Split ETD / ETA'
      };
      function clearHistory() {
        historyRequest += 1;
        const dialog = byId('history-dialog');
        if (dialog.open) dialog.close();
        byId('history-title').textContent = 'Order history';
        byId('history-message').textContent = '';
        byId('history-list').replaceChildren();
      }
      byId('history-dialog').addEventListener('close', () => {
        if (!byId('history-dialog').open) clearHistory();
      });
      const historyValue = (field, value) => {
        if (value == null || value === '') return 'Not set';
        if (['readyDate','etd','baseEta','eta','inHouse'].includes(field) && /^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDDMMYY(value);
        if (field === 'paid' && value === 'Pending') return 'Unpaid';
        return ['string','number','boolean'].includes(typeof value) ? String(value) : 'Not set';
      };
      async function openHistory(order) {
        if (!teamAdditions || !cloudRole) return;
        const ticket = epoch, request = ++historyRequest;
        const dialog = byId('history-dialog'), message = byId('history-message'), list = byId('history-list');
        byId('history-title').textContent = 'Order history · ' + order.ypo;
        list.replaceChildren();
        message.textContent = 'Loading history…';
        dialog.showModal();
        const current = () => ticket === epoch && request === historyRequest && dialog.open && cloudRole;
        try {
          const {data, error} = await cloud.history(order.id);
          if (!current()) return;
          if (error || !Array.isArray(data)) throw error || Error('Invalid history');
          message.textContent = data.length ? 'Latest recorded changes' : 'No changes recorded since history was enabled.';
          for (const event of data) {
            const li = document.createElement('li');
            const author = document.createElement('p');
            author.className = 'font-semibold';
            const timestamp = new Date(event.occurred_at);
            author.textContent = (event.actor_email || 'Unknown user') + (Number.isNaN(timestamp.valueOf()) ? '' :
              ' · ' + timestamp.toLocaleString('en-GB', {timeZone:'Indian/Antananarivo', dateStyle:'medium', timeStyle:'short'}) + ' (Madagascar)');
            li.className = 'py-2';
            li.append(author);
            const eventLabel = {created:'Order added', updated:'Order updated', deleted:'Order deleted'};
            if (Object.hasOwn(eventLabel,event.event_type)) {
              const summary = document.createElement('p');
              summary.textContent = eventLabel[event.event_type];
              li.append(summary);
            }
            for (const [key, change] of Object.entries(event.changes || {})) {
              if (!Object.hasOwn(historyLabels,key) || !change || typeof change !== 'object') continue;
              const detail = document.createElement('p');
              detail.textContent = historyLabels[key] + ': ' + historyValue(key,change.old) + ' → ' + historyValue(key,change.new);
              li.append(detail);
            }
            list.append(li);
          }
        } catch {
          if (current()) message.textContent = 'Order history is unavailable. Try again later.';
        }
      }
      function clearInvitations() {
        if (byId('team-dialog').open && isAdmin()) return;
        inviteRequest += 1;
        inviteReady = false;
        inviting = false;
        byId('invite-form').reset();
        byId('invite-list').replaceChildren();
        byId('invite-message').textContent = '';
        byId('send-invite').disabled = true;
      }
      const invitationStatuses = {sending:'Sending', pending:'Pending acceptance', accepted:'Accepted', needs_attention:'Needs attention'};
      async function loadInvitations() {
        const ticket = epoch, request = ++inviteRequest;
        const current = () => ticket === epoch && request === inviteRequest && isAdmin() && byId('team-dialog').open;
        try {
          const {data, error} = await cloud.invitations();
          if (!current()) return;
          if (error || !Array.isArray(data?.invitations)) throw error || Error('Invalid invitation list');
          inviteReady = data.delivery_ready === true;
          if (!inviteReady) byId('invite-message').textContent = 'Sending is off until an approved email sender is configured.';
          const list = byId('invite-list');
          list.replaceChildren();
          for (const invite of data.invitations) {
            const li = document.createElement('li');
            li.className = 'py-2';
            li.textContent = invite.email + ' · ' + invite.role + ' · ' +
              (Object.hasOwn(invitationStatuses,invite.status) ? invitationStatuses[invite.status] : 'Unknown');
            list.append(li);
          }
          if (!list.childElementCount) {
            const li = document.createElement('li');
            li.textContent = 'No invitations sent from YDT yet.';
            list.append(li);
          }
        } catch {
          if (current()) {
            inviteReady = false;
            byId('invite-message').textContent = 'Invitations unavailable. Check the team email setup.';
          }
        } finally {
          if (current()) controls();
        }
      }
      async function sendInvitation(event) {
        event.preventDefault();
        if (!teamAdditions || !isAdmin() || !inviteReady || inviting) return;
        const email = byId('invite-email').value.trim().toLowerCase(), role = byId('invite-role').value;
        const msg = byId('invite-message');
        if (!/^[^\s@]+@(?:flexknit\.com|accord-knits\.com)$/.test(email)) {
          msg.textContent = 'Use a Flexknit or Accord Knits work address.';
          return;
        }
        if (!['viewer','editor'].includes(role)) return;
        if (!window.confirm('Send a YDT ' + role + ' invitation to ' + email + '?')) return;
        const ticket = epoch, request = inviteRequest;
        const current = () => ticket === epoch && request === inviteRequest && isAdmin() && byId('team-dialog').open;
        inviting = true;
        controls();
        msg.textContent = 'Sending invitation…';
        try {
          const {data, error} = await cloud.invite(email, role);
          let code = data?.code;
          if (error?.context && typeof error.context.json === 'function') {
            try { code = (await error.context.json()).code; } catch { /* status unknown */ }
          }
          if (!current()) return;
          if (error || data?.invitation?.status !== 'pending') {
            msg.textContent = ({
              delivery_unavailable:'Supabase could not send the invitation. Check the team email setup.',
              already_registered:'That account already exists or has an invitation. Check the lists below.',
              invite_locked:'An invitation is already in progress. Check the list before trying again.',
              invalid_email:'Use a Flexknit or Accord Knits work address.',
              not_admin:'Only a YDT Admin can invite someone.'
            })[code] || 'The send was not confirmed. Check the invitation list before trying again.';
          } else {
            msg.textContent = 'Invitation sent to ' + email + '. Acceptance is still pending.';
            byId('invite-form').reset();
            void loadTeam();
          }
        } catch {
          if (current()) msg.textContent = 'The send was not confirmed. Check the invitation list before trying again.';
        } finally {
          if (current()) {
            inviting = false;
            controls();
            void loadInvitations();
          }
        }
      }

      function auditUserEmail() {
        const value = byId('activity-email').value.trim();
        if (value.includes('@')) return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : null;
        return emailForUsername(value);
      }
      function auditTime(date) {
        return new Date(date).toLocaleString('en-GB', {timeZone:'Indian/Antananarivo',dateStyle:'medium',timeStyle:'short'});
      }
      function auditEntry(event) {
        const eventLabels = {created:'Added',updated:'Edited',deleted:'Deleted'};
        const li = document.createElement('li');
        li.className = 'audit-event';
        const order = document.createElement('div'), meta = document.createElement('div'), details = document.createElement('div');
        const badge = document.createElement('span'), ref = document.createElement('p');
        badge.className = 'audit-badge';
        badge.dataset.action = event.event_type;
        badge.textContent = eventLabels[event.event_type] || 'Changed';
        ref.className = 'font-semibold';
        ref.textContent = event.ypo || 'Order ID ' + event.order_id;
        order.append(badge,ref);
        if (event.actor_email) {
          const actor = document.createElement('button');
          actor.type = 'button';
          actor.className = 'font-semibold text-blue-800 underline';
          actor.textContent = event.actor_email;
          actor.addEventListener('click', () => {
            byId('activity-email').value = event.actor_email;
            byId('activity-email').focus();
            void loadActivity();
          });
          meta.append(actor);
        } else meta.append('Unknown user');
        const timestamp = document.createElement('p'), time = document.createElement('time');
        time.dateTime = event.occurred_at;
        time.textContent = auditTime(event.occurred_at);
        timestamp.append(time);
        meta.append(timestamp);

        const keyFields = ['supplier','etd','eta','status'];
        const source = event.changes || {};
        const changes = (event.event_type === 'updated' ? Object.keys(historyLabels) : keyFields).filter(key => {
          const pair = source[key];
          if (!pair || typeof pair !== 'object') return false;
          return event.event_type === 'updated' ? historyValue(key,pair.old) !== historyValue(key,pair.new) :
            historyValue(key,event.event_type === 'deleted' ? pair.old : pair.new) !== 'Not set';
        });
        const addChanges = (target, keys) => {
          if (!keys.length) return;
          const dl = document.createElement('dl');
          dl.className = 'audit-diff';
          for (const key of keys) {
            const label = document.createElement('dt'), diff = document.createElement('dd');
            label.className = 'audit-field';
            label.textContent = historyLabels[key];
            const pair = source[key];
            if (event.event_type === 'updated') {
              const oldValue = document.createElement('span'), newValue = document.createElement('span');
              oldValue.className = 'audit-old';
              newValue.className = 'audit-new';
              oldValue.textContent = historyValue(key,pair.old);
              newValue.textContent = historyValue(key,pair.new);
              diff.append(oldValue,' → ',newValue);
            } else diff.textContent = historyValue(key,event.event_type === 'deleted' ? pair.old : pair.new);
            dl.append(label,diff);
          }
          target.append(dl);
        };
        if (!changes.length) details.textContent = event.event_type === 'updated' ? 'No displayable field changes.' :
          event.event_type === 'deleted' ? 'Order removed from the tracker.' : 'Order added to the tracker.';
        addChanges(details,changes.slice(0,4));
        if (changes.length > 4) {
          const more = document.createElement('details'), label = document.createElement('summary');
          label.className = 'cursor-pointer font-semibold text-blue-800';
          label.textContent = (changes.length - 4) + ' more changes';
          more.append(label);
          addChanges(more,changes.slice(4));
          details.append(more);
        }
        li.append(order,meta,details);
        return li;
      }

      let activityRequest = 0, activityCursor = null, activityFilters = null;
      function clearActivity() {
        activityRequest += 1;
        activityCursor = null;
        activityFilters = null;
        byId('activity-form').reset();
        byId('activity-list').replaceChildren();
        byId('activity-columns').classList.add('hidden');
        byId('activity-message').textContent = '';
        byId('activity-more').classList.add('hidden');
      }
      async function loadActivity(append = false) {
        if (!isAdmin() || (append && !activityCursor)) return;
        const dialog = byId('activity-dialog'), list = byId('activity-list');
        const message = byId('activity-message'), more = byId('activity-more');
        const request = ++activityRequest;
        const ticket = epoch;
        const current = () => request === activityRequest && ticket === epoch && isAdmin() && dialog.open;
        if (!append) {
          activityFilters = {
            p_email: auditUserEmail(),
            p_action: byId('activity-action').value || null,
            p_from: byId('activity-from').value || null,
            p_to: byId('activity-to').value || null
          };
          activityCursor = null;
          list.replaceChildren();
          byId('activity-columns').classList.add('hidden');
          if (byId('activity-email').value.trim() && !activityFilters.p_email) {
            more.classList.add('hidden');
            message.textContent = 'Enter a valid username or work email.';
            return;
          }
        }
        more.classList.add('hidden');
        if (activityFilters.p_from && activityFilters.p_to && activityFilters.p_from > activityFilters.p_to) {
          message.textContent = 'The start date must be on or before the end date.';
          return;
        }
        message.textContent = 'Loading activity…';
        try {
          const {data, error} = await cloud.activity({...activityFilters, p_before:activityCursor});
          if (!current()) return;
          if (error || !Array.isArray(data)) throw error || Error('Invalid response');
          for (const event of data.slice(0,50)) list.append(auditEntry(event));
          byId('activity-columns').classList.toggle('hidden', !list.children.length);
          activityCursor = data.length > 50 ? data[49].event_id : null;
          more.classList.toggle('hidden', !activityCursor);
          message.textContent = list.children.length ? list.children.length + ' shown · Latest first' : 'No recorded activity matches these filters.';
        } catch {
          if (current()) {
            message.textContent = 'Activity could not be loaded. Try again.';
            more.classList.toggle('hidden', !activityCursor);
          }
        }
      }

      // Notifications reuse the existing Admin-only, server-written audit history.
      // Only a read marker is kept on this browser; order details stay in memory.
      const notificationFields = {etd:'ETD', eta:'ETA', baseEta:'Original ETA', shipmentDates:'Split ETD / ETA'};
      let notificationRequest = 0, notificationLoading = false, notificationRevision = null;
      let notificationEvents = [], notificationSeen = 0, notificationLimited = false;
      let notificationError = false, notificationInitialized = false;
      const notificationKey = () => 'ydt-notifications-seen-v2:' + activeUser;
      function readNotificationMarker() {
        try {
          const stored = localStorage.getItem(notificationKey()) ??
            localStorage.getItem('ydt-notifications-seen-v1:' + activeUser);
          if (stored !== null && /^\d+$/.test(stored) && Number.isSafeInteger(Number(stored))) return Number(stored);
        } catch {}
        return null;
      }
      const notificationDate = value => String(value ?? '').trim();
      function notificationChanges(row) {
        return Object.keys(notificationFields).filter(key => {
          const value = row.changes?.[key];
          return value && notificationDate(value.old) !== notificationDate(value.new);
        }).map(key => ({key, ...row.changes[key]}));
      }
      function clearNotifications() {
        notificationRequest += 1;
        notificationLoading = false;
        notificationRevision = null;
        notificationEvents = [];
        notificationSeen = 0;
        notificationInitialized = false;
        notificationError = false;
        notificationLimited = false;
        if (byId('notifications-dialog').open) byId('notifications-dialog').close();
        byId('notifications-filter').value = 'all';
        renderNotifications();
      }
      function renderNotifications() {
        const unread = notificationEvents.filter(row => row.event_id > notificationSeen).length;
        const badge = byId('notifications-badge');
        badge.textContent = unread ? String(unread) : '';
        badge.classList.toggle('hidden', !unread);
        const trigger = byId('open-notifications');
        if (!unread && document.activeElement === trigger) byId('refresh-orders').focus();
        trigger.classList.toggle('hidden', !isAdmin() || !unread);
        trigger.setAttribute('aria-label', unread ? 'Notifications, ' + unread + ' unread' : 'Notifications');
        byId('notifications-read').disabled = !unread;
        byId('notifications-refresh').disabled = notificationLoading;
        const list = byId('notifications-list');
        list.replaceChildren();
        const status = byId('notifications-message');
        status.textContent = '';
        if (!byId('notifications-dialog').open) return;
        const filter = byId('notifications-filter').value;
        for (const row of notificationEvents) {
          const fresh = row.event_id > notificationSeen;
          if (filter === 'unread' ? !fresh : (filter !== 'all' && row.event_type !== filter)) continue;
          const isNewOrder = row.event_type === 'created';
          const li = document.createElement('li');
          li.className = 'py-3';
          const title = document.createElement('p');
          title.className = 'font-semibold';
          title.textContent = (fresh ? 'Unread · ' : '') + (isNewOrder ? 'New order' : 'Schedule changed') + ' · ' + (row.ypo || 'Order ID ' + row.order_id);
          const meta = document.createElement('p');
          meta.className = 'text-slate-600';
          meta.textContent = (row.actor_email || 'Unknown user') + ' · ' + auditTime(row.occurred_at);
          li.append(title, meta);
          if (!isNewOrder) for (const change of notificationChanges(row)) {
            const detail = document.createElement('p');
            detail.textContent = notificationFields[change.key] + ': ' + historyValue(change.key,change.old) + ' → ' + historyValue(change.key,change.new);
            li.append(detail);
          }
          list.append(li);
        }
        status.textContent = notificationError ? 'Could not refresh alerts. Try Refresh.' :
          notificationLoading ? 'Checking for updates…' :
          (list.children.length ? 'Latest first · Madagascar time' : 'No alerts match this view.') +
          (notificationLimited ? ' Showing alerts from the 250 most recent audit entries.' : '');
      }
      async function loadNotifications(force = false) {
        if (!isAdmin() || !activeUser || notificationLoading || (!force && cloudRevision === notificationRevision)) return;
        const request = ++notificationRequest, ticket = epoch, revision = cloudRevision;
        const current = () => request === notificationRequest && ticket === epoch && isAdmin();
        notificationLoading = true;
        notificationError = false;
        renderNotifications();
        try {
          const found = [];
          let before = null, newest = 0;
          const stored = readNotificationMarker();
          const firstVisit = !notificationInitialized && stored === null;
          for (let page = 0; page < 5; page += 1) {
            const {data,error} = await cloud.activity({p_before:before});
            if (!current()) return;
            if (error || !Array.isArray(data)) throw error || Error('Invalid alert response');
            if (page === 0 && Number.isSafeInteger(data[0]?.event_id)) newest = data[0].event_id;
            if (firstVisit) break; // Existing history is not a new notification.
            for (const row of data.slice(0,50)) {
              if (!Number.isSafeInteger(row.event_id) || row.event_id < 1) continue;
              if (row.event_type === 'created' || (row.event_type === 'updated' && notificationChanges(row).length)) found.push(row);
            }
            before = data.length > 50 ? data[49].event_id : null;
            if (!before) break;
          }
          notificationSeen = Math.max(notificationSeen, readNotificationMarker() ?? (firstVisit ? newest : 0));
          notificationInitialized = true;
          try { localStorage.setItem(notificationKey(), String(notificationSeen)); } catch {}
          notificationEvents = found;
          notificationLimited = Boolean(before);
          notificationRevision = revision;
        } catch {
          if (current()) notificationError = true;
        } finally {
          if (current()) {
            notificationLoading = false;
            renderNotifications();
            if (!notificationError && cloudRevision !== revision) void loadNotifications();
          }
        }
      }

      function advanceMfa() {
        mfaReady = true;
        byId('mfa-sign-in-form').classList.add('hidden');
        byId('mfa-sign-in-code').value = '';
        byId('mfa-check-retry').classList.add('hidden');
        byId('session-message').textContent = 'Checking your team access…';
        void pullOrders(true);
      }
      async function checkMfa() {
        if (!activeUser || mfaBusy || mfaReady) return;
        const ticket = epoch, request = ++mfaRequest;
        const current = () => ticket === epoch && request === mfaRequest && Boolean(activeUser);
        mfaBusy = true;
        const note = byId('session-message');
        byId('mfa-check-retry').classList.add('hidden');
        note.textContent = 'Checking account security…';
        try {
          const level = await cloud.mfaLevel();
          if (!current()) return;
          const l = level.data;
          if (level.error || !['aal1','aal2'].includes(l?.currentLevel) ||
              !['aal1','aal2'].includes(l?.nextLevel)) throw Error('Unknown session level');
          if (l.currentLevel === 'aal2' && l.nextLevel === 'aal1') {
            note.textContent = 'Your security setup changed. Use another account to sign in again.';
            return;
          }
          if (l.currentLevel === 'aal2' || l.nextLevel === 'aal1') {advanceMfa();return;}
          const {data,error} = await cloud.mfaFactors();
          if (!current()) return;
          if (error || !Array.isArray(data?.totp)) throw Error('Unable to list factors');
          const factors = data.totp.filter(f => f.status === 'verified' && typeof f.id === 'string');
          if (!factors.length) {
            note.textContent = 'No supported authenticator is available for this account. Contact the project owner for recovery.';
            return;
          }
          const select = byId('mfa-factor-select');
          select.replaceChildren(...factors.map((f,i) => new Option(f.friendly_name || 'Authenticator ' + (i+1),f.id)));
          byId('mfa-sign-in-form').classList.remove('hidden');
          byId('mfa-sign-in-code').focus();
          note.textContent = 'Open your authenticator app and enter the current code here.';
        } catch {
          if (current()) {
            note.textContent = 'Could not check account security. Check your connection and retry.';
            byId('mfa-check-retry').classList.remove('hidden');
          }
        } finally {
          if (current()) mfaBusy = false;
        }
      }
      async function verifySignInMfa() {
        if (!activeUser || mfaReady || mfaBusy || byId('mfa-sign-in-form').classList.contains('hidden')) return;
        const field = byId('mfa-sign-in-code'), code = field.value.trim(), factor = byId('mfa-factor-select').value;
        if (!factor || !/^\d{6}$/.test(code)) return;
        const ticket = epoch, request = ++mfaRequest;
        const current = () => ticket === epoch && request === mfaRequest && Boolean(activeUser);
        const verify = byId('mfa-sign-in-verify'), note = byId('session-message');
        mfaBusy = true;
        verify.disabled = true;
        field.value = '';
        note.textContent = 'Verifying…';
        try {
          const {error} = await cloud.mfaVerify(factor,code);
          if (!current()) return;
          if (error) throw error;
          const level = await cloud.mfaLevel();
          if (!current()) return;
          if (level.error || level.data?.currentLevel !== 'aal2' || level.data?.nextLevel !== 'aal2') throw Error('Verification not yet confirmed');
          advanceMfa();
        } catch {
          if (current()) {
            note.textContent = 'Could not confirm that code. Try the next code or retry the security check.';
            byId('mfa-check-retry').classList.remove('hidden');
            field.focus();
          }
        } finally {
          if (current()) {mfaBusy=false;verify.disabled=false;}
        }
      }
      function authenticatorQrSource(value) {
        // Supabase emits a rectangle for every QR module; ordinary SVGs can exceed 80 KB.
        if (typeof value !== 'string' || value.length > 512 * 1024) return '';
        const prefix = /^data:image\/svg\+xml(?:;(?:utf-8|charset=utf-8))?,/i;
        const wrapped = prefix.test(value);
        let svg = value.replace(prefix, '').trim();
        if (wrapped && /^%3c/i.test(svg)) {
          try { svg = decodeURIComponent(svg); } catch { return ''; }
        }
        if (!/^(?:<\?xml\s[^>]*\?>\s*)?<svg(?:\s|>)/i.test(svg)) return '';
        // Escape the document before using it as an image; never insert SVG markup into the DOM.
        return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      }
      function clearSetupFields() {
        byId('security-enroll-form').classList.add('hidden');
        byId('security-enroll-form').reset();
        byId('security-key').value = '';
        const qr = byId('security-qr');
        qr.onload = qr.onerror = null;
        qr.removeAttribute('src');
        qr.classList.add('hidden');
        byId('security-qr-help').textContent = '';
      }
      async function discardPending(factor) {
        if (!factor || factor.user !== activeUser || factor.ticket !== epoch) return;
        try {
          const {data,error}=await cloud.mfaFactors();
          if (!error && factor.user === activeUser && factor.ticket === epoch &&
              data?.all?.some(f=>f.id===factor.id && f.status==='unverified')) await cloud.mfaCancel(factor.id);
        } catch {}
      }
      function closeSecurity(force = false) {
        if (securityBusy && !force) return;
        const prior = pendingFactor;
        pendingFactor = null;
        securityRequest += 1;
        securityBusy = false;
        clearSetupFields();
        byId('security-summary').textContent = '';
        byId('security-message').textContent = '';
        byId('security-dialog').close();
        void discardPending(prior);
      }
      const securityCurrent = (req,ticket) => req===securityRequest && ticket===epoch && isAdmin() && byId('security-dialog').open;
      function securityButtons(busy) {
        securityBusy=busy;
        for (const id of ['security-close','security-enroll','security-verify','security-sign-out-all']) byId(id).disabled=busy;
      }
      async function loadSecurity(message = '') {
        const summary=byId('security-summary'), button=byId('security-enroll');
        const req=++securityRequest,ticket=epoch;
        clearSetupFields();
        button.classList.add('hidden');
        securityButtons(true);
        summary.textContent='Checking your authenticators…';
        byId('security-message').textContent=message;
        try {
          const {data,error}=await cloud.mfaFactors();
          if (!securityCurrent(req,ticket)) return;
          if(error || !Array.isArray(data?.totp)) throw Error('Unknown factors');
          const count=data.totp.filter(f=>f.status==='verified').length;
          summary.textContent=count ? count + (count===1 ? ' authenticator is active.' : ' authenticators are active.') : 'No authenticator enrolled yet.';
          button.textContent=count ? 'Add backup authenticator' : 'Set up authenticator';
          button.classList.remove('hidden');
        } catch {
          if(securityCurrent(req,ticket)) summary.textContent='Could not check authenticators. Close and reopen Account security to try again.';
        } finally {
          if(securityCurrent(req,ticket)) securityButtons(false);
        }
      }
      async function enrollSecurity() {
        if(!isAdmin() || securityBusy || pendingFactor || !byId('security-dialog').open) return;
        const req=++securityRequest,ticket=epoch,user=activeUser;
        const msg=byId('security-message'), button=byId('security-enroll');
        securityButtons(true);
        msg.textContent='Preparing your authenticator…';
        try {
          const {data,error}=await cloud.mfaEnroll();
          const factor=data?.id ? {id:data.id,user,ticket} : null;
          if(!securityCurrent(req,ticket)){void discardPending(factor);return;}
          if(error || !factor || !/^[A-Z2-7]{16,128}$/i.test(data?.totp?.secret || '')) {
            void discardPending(factor);
            throw Error('Invalid authenticator data');
          }
          pendingFactor=factor;
          const qr=byId('security-qr');
          const help=byId('security-qr-help'), source=authenticatorQrSource(data.totp.qr_code);
          const manual='QR code unavailable. You can still add YDT using the manual setup key below.';
          help.textContent=source ? 'Loading your private QR code…' : manual;
          if(source) {
            qr.onload=()=>{
              if (!securityCurrent(req,ticket) || pendingFactor!==factor) return;
              qr.classList.remove('hidden');
              help.textContent='Scan this QR code in Google, Microsoft (Other account), or Proton Authenticator.';
            };
            qr.onerror=()=>{
              if (!securityCurrent(req,ticket) || pendingFactor!==factor) return;
              qr.classList.add('hidden');
              help.textContent=manual;
            };
            qr.src=source;
          }
          byId('security-key').value=data.totp.secret;
          byId('security-enroll-form').classList.remove('hidden');
          button.classList.add('hidden');
          msg.textContent='After adding YDT in your authenticator, enter the six-digit code below. Don’t share the QR code or setup key.';
        } catch {
          if(securityCurrent(req,ticket)) msg.textContent='Could not start setup. Your current sign-in is unchanged.';
        } finally {
          if(securityCurrent(req,ticket)) securityButtons(false);
        }
      }
      async function verifyEnrollment() {
        const factor=pendingFactor, input=byId('security-code'), code=input.value.trim();
        if(!factor || !isAdmin() || securityBusy || !/^\d{6}$/.test(code)) return;
        const req=++securityRequest,ticket=epoch;
        const msg=byId('security-message');
        securityButtons(true);
        input.value='';
        msg.textContent='Checking your code…';
        try {
          const {error}=await cloud.mfaVerify(factor.id,code);
          if(!securityCurrent(req,ticket)) return;
          if(error) throw error;
          pendingFactor=null;
          clearSetupFields();
          await loadSecurity('Authenticator verified. Keep this session open and test a fresh sign-in before relying on it.');
        } catch {
          if(securityCurrent(req,ticket)) {
            msg.textContent='Could not verify the code. Try the next six-digit code.';
            input.focus();
          }
        } finally {
          if(securityCurrent(req,ticket)) securityButtons(false);
        }
      }
      function startCloud() {
        const message = byId('session-message');
        byId('password-sign-in').disabled = !cloud;
        if (!cloud) {
          message.textContent = 'Cloud setup is not connected. Ask your administrator to finish configuring YDT.';
          return;
        }
        cloud.onSession(id => {
          if (id === activeUser && id) return;
          epoch += 1;
          activeUser = id;
          pullInProgress = false;
          saving = false;
          lockWorkspace(id ? 'Checking your team access…' : 'Use your YDT username to sign in.');
          mfaReady = false;
          mfaBusy = false;
          mfaRequest += 1;
          byId('mfa-sign-in-verify').disabled = false;
          if (id) void checkMfa();
        });
        byId('sign-in-form').addEventListener('submit', async event => {
          event.preventDefault();
          const button = byId('password-sign-in');
          const password = byId('login-password');
          const email = emailForUsername(byId('login-username').value);
          if (!email) { message.textContent = 'Enter your YDT username, not your email address.'; return; }
          button.disabled = true;
          try {
            const {error} = await cloud.passwordSignIn(email,password.value);
            if (error) throw error;
          } catch {
            message.textContent = 'Could not sign in. Check your username and password and try again.';
          } finally {
            password.value = '';
            button.disabled = false;
          }
        });
        const passwordDialog = byId('password-dialog');
        byId('open-password').addEventListener('click', () => {
          if (!cloudRole) return;
          byId('password-message').textContent = '';
          byId('password-form').reset();
          passwordDialog.showModal();
        });
        passwordDialog.addEventListener('close', () => byId('password-form').reset());
        byId('password-form').addEventListener('submit', async e => {
          e.preventDefault();
          if (!cloudRole) return;
          const next = byId('new-password'), confirm = byId('confirm-password');
          const msg = byId('password-message'), button = byId('save-password');
          if (next.value !== confirm.value) { msg.textContent = 'The passwords do not match.'; return; }
          const ticket = epoch;
          button.disabled = true;
          try {
            const {error} = await cloud.setPassword(next.value);
            if (error) throw error;
            if (ticket === epoch && passwordDialog.open) msg.textContent = 'Password saved. You can use it the next time you sign in.';
          } catch {
            if (ticket === epoch && passwordDialog.open) msg.textContent = 'Could not set the password. Sign in again and choose a strong, unique password.';
          } finally {
            next.value = confirm.value = '';
            button.disabled = false;
          }
        });
        byId('open-activity').addEventListener('click', () => {
          if (!isAdmin()) return;
          byId('team-dialog').close();
          clearActivity();
          byId('activity-dialog').showModal();
          void loadActivity();
        });
        byId('activity-dialog').addEventListener('close',()=>{
          if (!byId('activity-dialog').open) clearActivity();
        });
        byId('activity-form').addEventListener('submit', e => {e.preventDefault(); void loadActivity();});
        byId('activity-reset').addEventListener('click', () => {
          byId('activity-form').reset();
          void loadActivity();
        });
        byId('open-notifications').addEventListener('click', () => {
          if (!isAdmin() || !notificationEvents.some(row => row.event_id > notificationSeen)) return;
          byId('notifications-dialog').showModal();
          renderNotifications();
          void loadNotifications(true);
        });
        byId('notifications-filter').addEventListener('change', renderNotifications);
        byId('notifications-refresh').addEventListener('click', () => void loadNotifications(true));
        byId('notifications-read').addEventListener('click', () => {
          if (!isAdmin() || !notificationEvents.length) return;
          notificationSeen = Math.max(notificationSeen, notificationEvents[0].event_id);
          try { localStorage.setItem(notificationKey(), String(notificationSeen)); } catch {}
          byId('notifications-dialog').close();
          renderNotifications();
          byId('refresh-orders').focus();
        });
        window.addEventListener('storage', event => {
          if (!isAdmin() || event.key !== notificationKey()) return;
          const saved = Number(event.newValue);
          if (Number.isSafeInteger(saved) && saved > 0) {
            notificationSeen = Math.max(notificationSeen, saved);
            renderNotifications();
          }
        });
        byId('activity-more').addEventListener('click', () => void loadActivity(true));
        async function signOut(all = false) {
          activeUser = null;
          epoch += 1;
          mfaReady = false;
          mfaBusy = false;
          mfaRequest += 1;
          lockWorkspace('Signing out…');
          try {
            const {error} = await cloud.signOut(all);
            if (error) throw error;
          } catch {
            message.textContent = 'Could not verify sign-out. Close this tab on a shared device.';
          }
        }
        byId('sign-out').addEventListener('click', () => void signOut());
        byId('sign-out-gate').addEventListener('click', () => void signOut());
        byId('security-sign-out-all').addEventListener('click', () => {
          if (isAdmin() && !securityBusy && window.confirm('Sign out of YDT on all devices, including this one?')) void signOut(true);
        });
        byId('mfa-check-retry').addEventListener('click', () => void checkMfa());
        byId('mfa-sign-in-form').addEventListener('submit', e => {e.preventDefault();void verifySignInMfa();});
        byId('open-security').addEventListener('click', () => {
          if (!isAdmin()) return;
          byId('security-dialog').showModal();
          void loadSecurity();
        });
        byId('security-close').addEventListener('click', () => closeSecurity());
        byId('security-dialog').addEventListener('cancel', e => {e.preventDefault();closeSecurity();});
        byId('security-enroll').addEventListener('click', () => void enrollSecurity());
        byId('security-enroll-form').addEventListener('submit', e => {e.preventDefault();void verifyEnrollment();});
        byId('refresh-orders').addEventListener('click', () => pullOrders(true));
        byId('save-recovery').addEventListener('click', () => {
          if (unsavedOrders) downloadBackup(unsavedOrders, 'unsaved-copy');
        });
        byId('open-team').addEventListener('click', () => {
          if (!isAdmin()) return;
          byId('team-message').textContent = '';
          byId('team-dialog').showModal();
          void loadTeam();
          if (teamAdditions) void loadInvitations();
        });
        byId('staff-action').addEventListener('change', () =>
          byId('staff-role-row').classList.toggle('hidden', byId('staff-action').value === 'reset'));
        byId('staff-form').addEventListener('submit', async event => {
          event.preventDefault();
          if (!isAdmin()) return;
          const action = byId('staff-action').value;
          const email = byId('staff-email').value.trim().toLowerCase();
          const password = byId('staff-password');
          const role = byId('staff-role').value;
          const username = usernameForEmail(email);
          const msg = byId('staff-message'), button = byId('save-staff');
          if (!username || emailForUsername(username) !== email) {
            msg.textContent = 'Use a verified @flexknit.com or @accord-knits.com work address with a supported username.';
            return;
          }
          if (new TextEncoder().encode(password.value).length > 72) {
            msg.textContent = 'This password is too long. Choose 12–72 characters using standard letters, digits or symbols.';
            return;
          }
          if (!window.confirm((action === 'create' ? 'Create access for ' : 'Replace the staff password for ') + email + '? No email will be sent.')) return;
          const ticket = epoch;
          button.disabled = true;
          try {
            const {data,error} = await cloud.staffAccount({action,email,password:password.value,role});
            if (ticket !== epoch || !isAdmin() || !byId('team-dialog').open) return;
            if (error) throw error;
            const messages = {
              exists:'This account already exists. Use Reset staff password if they already have a YDT role, or assign a role under Existing access.',
              role_pending:'The account was made, but the role was not confirmed. Check Existing access before retrying.',
              not_staff:'Only current Editors and Viewers can be reset here. Admins must use their own password settings or project-owner recovery.',
              invalid:'Check the work email, role and password rules.',
              failed:'Supabase could not complete the change. Check the account before retrying.'
            };
            msg.textContent = data?.ok ? 'Saved. Username: ' + username + '. No email sent.' :
              messages[data?.code] || messages.failed;
            if (data?.ok) void loadTeam();
          } catch {
            if (ticket === epoch && isAdmin()) msg.textContent = 'Save was not confirmed. Check the member list before retrying.';
          } finally {
            password.value = '';
            button.disabled = false;
          }
        });
        byId('close-team').addEventListener('click', () => byId('team-dialog').close());
        byId('team-dialog').addEventListener('close', () => {
          clearInvitations();
          byId('staff-password').value = '';
          byId('staff-message').textContent = '';
        });
        byId('invite-form').addEventListener('submit', sendInvitation);
        byId('team-form').addEventListener('submit', async event => {
          event.preventDefault();
          if (!isAdmin()) return;
          const email = byId('member-email').value.trim();
          const selection = byId('member-role').value;
          if ((selection === 'revoke' || selection === 'admin') &&
              !window.confirm(selection === 'revoke' ? 'Revoke workspace access for ' + email + '?'
                 : 'Grant administrative access to ' + email + '?')) return;
          const ticket = epoch;
          const button = byId('save-member');
          button.disabled = true;
          try {
            const {error} = await cloud.setMember(email, selection === 'revoke' ? null : selection);
            if (ticket !== epoch) return;
            byId('team-message').textContent = error
              ? (error.code === '22023' ? error.message : 'Access could not be changed.')
              : 'Access updated.';
            if (!error) void loadTeam();
          } catch {
            if (ticket === epoch) byId('team-message').textContent = 'Access update not confirmed.';
          } finally {
            button.disabled = false;
          }
        });
        document.addEventListener('visibilitychange', () => { if (!document.hidden) void pullOrders(true); });
        window.addEventListener('online', () => pullOrders(true));
        setInterval(() => { if (!document.hidden) void pullOrders(); }, 15000);
      }
      function updateSplitControls() {
        if (!cloudRole) {closeSplit(true);return;}
        const editable = mayEdit() && splitDraft.editable;
        for (const input of byId('split-form').querySelectorAll('input,select,button')) input.disabled = !editable;
        byId('split-save').disabled = !editable || splitDraft.revision !== cloudRevision;
        byId('split-add').disabled = !editable || byId('split-legs').children.length >= 20;
        for (const remove of byId('split-legs').querySelectorAll('[data-split-remove]')) {
          remove.disabled = !editable || (!isAdmin() && remove.dataset.hasShipment === 'true');
        }
        if (!saving && splitDraft.revision !== cloudRevision && splitDraft.editable) byId('split-message').textContent =
          'Orders changed while this window was open. Copy any unsaved values, then close and reopen Shipments.';
      }
      function addSplitRow(leg, fallbackMode) {
        const row = document.createElement('fieldset');
        row.className = 'split-leg';
        row.dataset.id = leg?.id || crypto.randomUUID();
        const label = document.createElement('legend');
        label.textContent = 'Shipment';
        row.append(label);
        const input = (title, key, type, value, limit) => {
          const wrap = document.createElement('label'), field = document.createElement('input');
          wrap.textContent = title;
          field.type = type;
          field.dataset.field = key;
          field.value = value;
          if (limit) field.maxLength = limit;
          if (key.endsWith('Grams')) {field.inputMode = 'decimal';field.placeholder = '0';}
          if (type === 'date') {field.min = '0001-01-01';field.max = '9999-12-31';}
          wrap.append(field);
          row.append(wrap);
          return field;
        };
        const ref = input('Shipment reference', 'ref','text',leg?.ref ?? '',80);
        ref.placeholder = 'e.g. BL, AWB or booking number';
        const wrap = document.createElement('label'), mode = document.createElement('select');
        wrap.textContent = 'Mode';
        mode.dataset.field = 'mode';
        for (const [value,title] of [['SEA','Sea'],['AIR','Air'],['COU','Courier']]) mode.add(new Option(title,value));
        mode.value = leg?.mode || (['SEA','AIR','COU'].includes(fallbackMode) ? fallbackMode : 'SEA');
        wrap.append(mode);
        row.append(wrap);
        input('ETD','etd','date',leg?.etd ?? '');
        input('ETA','eta','date',leg?.eta ?? '');
        input('Shipped (kg)','shippedGrams','text',leg ? leg.shippedGrams / 1000 : '',13);
        input('Received (kg)','receivedGrams','text',leg ? leg.receivedGrams / 1000 : '',13);
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'text-rose-800 underline text-sm';
        remove.textContent = 'Remove shipment';
        remove.dataset.splitRemove = '';
        remove.dataset.hasShipment = String(Boolean(leg?.shippedGrams));
        remove.addEventListener('click', () => {
          if (!mayEdit() || (!isAdmin() && leg?.shippedGrams)) return;
          if (leg && !window.confirm('Remove saved shipment ' + leg.ref + ' from this order? This takes effect when you save.')) return;
          row.remove();
          splitDirty = true;
          updateSplitControls();
          previewSplit();
          if (!byId('split-add').disabled) byId('split-add').focus();
        });
        row.append(remove);
        byId('split-legs').append(row);
        return ref;
      }
      function readSplit() {
        const weight = byId('split-ordered').value;
        const legs = [...byId('split-legs').children].map(row => {
          const entries = Object.fromEntries([...row.querySelectorAll('[data-field]')].map(el => {
            if (!el.validity.valid) throw Error('Enter a valid shipment date.');
            return [el.dataset.field, el.dataset.field.endsWith('Grams') ? grams(el.value.trim() || '0') : el.value.trim()];
          }));
          return {id:row.dataset.id,...entries};
        });
        return {orderedGrams:weight.trim() ? grams(weight) : 0, legs};
      }
      function previewSplit() {
        byId('split-empty').classList.toggle('hidden', Boolean(byId('split-legs').children.length));
        let b;
        try { b=balance(readSplit()); } catch {}
        for (const [id,key] of [['split-shipped','shipped'],['split-received','received'],['split-not-shipped','unshipped'],['split-outstanding','open']]) {
          const value = b?.[key];
          byId(id).textContent = Number.isFinite(value) && value >= 0 ? kg(value) : '—';
        }
      }
      function closeSplit(force = false) {
        if (!splitDraft) return;
        if (!force && splitDirty && !window.confirm('Discard unsaved shipment changes?')) return;
        const before = splitDraft;
        splitDraft = null;
        splitDirty = false;
        byId('split-dialog').close();
        byId('split-form').reset();
        byId('split-legs').replaceChildren();
        byId('split-message').textContent = '';
        if (cloudRole) [...byId('orders-tbody').querySelectorAll('[data-action="split"]')].find(el => el.dataset.id === before.id)?.focus();
      }
      function openSplit(order) {
        splitDraft = {id:order.id,mode:order.mode,revision:cloudRevision,ticket:epoch,editable:mayEdit()};
        splitDirty = false;
        byId('split-title').textContent = 'Split shipments · ' + order.ypo;
        byId('split-ordered').value = order.split ? order.split.orderedGrams / 1000 : '';
        byId('split-legs').replaceChildren();
        for (const leg of order.split?.legs || []) addSplitRow(leg,order.mode);
        byId('split-add').classList.toggle('hidden',!splitDraft.editable);
        byId('split-save').classList.toggle('hidden',!splitDraft.editable);
        byId('split-message').textContent = splitDraft.editable ?
          'Only an Admin can remove a saved shipment with shipped yarn.' : 'View only.';
        updateSplitControls();
        previewSplit();
        byId('split-dialog').showModal();
      }
      byId('split-close').addEventListener('click', () => closeSplit());
      byId('split-dialog').addEventListener('cancel', e => {e.preventDefault();closeSplit();});
      byId('split-form').addEventListener('input', () => {splitDirty=true;previewSplit();});
      byId('split-add').addEventListener('click', () => {
        if (!splitDraft?.editable || !mayEdit() || byId('split-legs').children.length >= 20) return;
        addSplitRow(null, splitDraft.mode).focus();
        splitDirty=true;
        updateSplitControls();
        previewSplit();
      });
      byId('split-form').addEventListener('submit', async e => {
        e.preventDefault();
        const draft = splitDraft;
        if (!draft?.editable || !mayEdit() || draft.ticket !== epoch || draft.revision !== cloudRevision) return;
        let value;
        try { value=validateSplit(readSplit()); }
        catch (error) {byId('split-message').textContent=error.message;return;}
        const current = orders.find(order => order.id === draft.id);
        if (!current) return;
        if (await replaceOrders(orders.map(order => order.id === draft.id ? {...current,split:value} : order),draft.revision)) {
          if (splitDraft === draft) closeSplit(true);
          showToast('Shipments saved · ' + kg(balance(value).open) + ' outstanding');
        } else if (splitDraft === draft && cloudRevision === draft.revision) {
          byId('split-message').textContent = 'Save wasn’t confirmed. Review the sync message before trying again.';
        }
      });

      function escapeHTML(value) {
        return String(value ?? '').replace(/[&<>"']/g, ch => ({
          '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[ch]);
      }

      function downloadBackup(items = orders, label = "backup") {
        const date = new Date().toISOString();
        const data = { format: label === 'unsaved-copy' ? 'fleximp-unsaved-copy' : 'fleximp-orders', version: 1, exportedAt: date, orders: items };
        const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'YDT-' + label + '-' + date.slice(0, 10) + '.json';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast('Downloaded ' + items.length + ' order(s), including filtered-out rows');
      }

      function readBackup(raw) {
        const data = JSON.parse(raw);
        if (data?.format === 'fleximp-unsaved-copy') throw Error('Unsaved copies are for review, not full restore.');
        if (!data || data.format !== 'fleximp-orders' || data.version !== 1 || !Array.isArray(data.orders)) {
          throw new Error('Unknown backup format');
        }
        const ids = new Set();
        return data.orders.map(order => {
          if (!order || typeof order.id !== 'string' || !order.id || ids.has(order.id) ||
              typeof order.ypo !== 'string' || typeof order.supplier !== 'string') {
            throw new Error('Invalid order');
          }
          ids.add(order.id);
          const clean = {};
          const fields = ['id', 'ypo', 'focus', 'supplier', 'readyDate', 'origin', 'payment', 'mode', 'etd', 'baseEta', 'eta', 'inHouse', 'exemption', 'carrier', 'buyer', 'status', 'paid', 'followUpOwner', 'nextAction'];
          for (const name of fields) {
            if (!Object.hasOwn(order, name)) continue;
            if (typeof order[name] !== 'string') throw new Error('Invalid text field');
            clean[name] = name === 'readyDate' ? importDate(order[name]) : order[name];
          }
          for (const name of ['usd', 'delayDays']) {
            if (!Object.hasOwn(order, name)) continue;
            if (!Number.isFinite(order[name])) throw new Error('Invalid number');
            clean[name] = order[name];
          }
          if (Object.hasOwn(order,'split')) {
            validateSplit(order.split);
            clean.split = structuredClone(order.split);
          }
          return clean;
        });
      }

      function showToast(msg) {
        const el = document.getElementById('toast');
        document.getElementById('toast-msg').textContent = msg;
        el.classList.remove('hidden');
        setTimeout(() => el.classList.add('hidden'), 2500);
      }

      function formatDDMMYY(iso) {
        if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '—';
        const [y, m, d] = iso.split('-');
        return `${d}/${m}/${y.slice(2)}`;
      }

      function addDays(iso, days) {
        if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
        const d = new Date(iso + 'T00:00:00');
        d.setDate(d.getDate() + days);
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
      }

      function renderExemptionDaysControl(o) {
        const ex = o.exemption || 'No Delay';
        const rule = Object.hasOwn(EXEMPTION_RULES, ex) ? EXEMPTION_RULES[ex] : EXEMPTION_RULES['No Delay'];
        const days = typeof o.delayDays === 'number' ? o.delayDays : rule.defaultDays;
        if (ex === 'No Delay') return '';
        if (rule.type === 'fixed') {
          return `<span class="text-[10px] font-semibold text-rose-700 bg-rose-50 px-1.5 py-0.5 rounded">+${days}d</span>`;
        }
        if (rule.type === 'select') {
          return `<select data-action="delay-days" data-id="${escapeHTML(o.id)}" class="text-[10px] font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded px-1 py-0.5 focus:outline-none">
            ${rule.options.map(d => `<option value="${d}" ${Number(days) === d ? 'selected' : ''}>+${d}d</option>`).join('')}
          </select>`;
        }
        return `<input type="number" min="0" max="90" data-action="delay-days" data-id="${escapeHTML(o.id)}" value="${days}" title="Custom delay days" class="w-[44px] text-[10px] font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded px-1 py-0.5 focus:outline-none" />`;
      }

      function getCarrierOptions(mode, current) {
        const list = Object.hasOwn(CARRIERS_BY_MODE, mode) ? CARRIERS_BY_MODE[mode] : CARRIERS_BY_MODE.SEA;
        const opts = current && !list.includes(current) ? [current, ...list] : list;
        return opts.map(c => `<option value="${escapeHTML(c)}" ${c === current ? 'selected' : ''}>${escapeHTML(c)}</option>`).join('');
      }

      function populateModalCarrier(mode, selectedCarrier) {
        const el = document.getElementById('f-carrier');
        const list = Object.hasOwn(CARRIERS_BY_MODE, mode) ? CARRIERS_BY_MODE[mode] : CARRIERS_BY_MODE.SEA;
        el.innerHTML = getCarrierOptions(mode, selectedCarrier && list.includes(selectedCarrier) ? selectedCarrier : list[0]);
      }

      function getSuppliersList() {
        const fromOrders = [...new Set(orders.map(o => o.supplier).filter(Boolean))];
        const existing = new Set(fromOrders.map(x => x.trim().replace(/\s+/g,' ').toLowerCase()));
        const extra = supplierDirectory.filter(x => !existing.has(x.trim().replace(/\s+/g,' ').toLowerCase()));
        return [...new Set([...fromOrders,...extra])].sort((a,b) => a.localeCompare(b));
      }


      function populateSupplierDropdowns(selectedValue) {
        const list = getSuppliersList();
        const filterEl = document.getElementById('filter-supplier');
        const prevFilter = filterEl.value;
        const orderSuppliers = [...new Set(orders.map(o => o.supplier).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
        filterEl.innerHTML = '<option value="ALL">All Suppliers</option>' + orderSuppliers.map(s => `<option value="${escapeHTML(s)}">${escapeHTML(s)}</option>`).join('');
        if (prevFilter && (prevFilter === 'ALL' || orderSuppliers.includes(prevFilter))) filterEl.value = prevFilter;

        if (selectedValue === undefined && !byId('order-modal').classList.contains('hidden')) return;
        const modalEl = document.getElementById('f-supplier');
        modalEl.innerHTML = (list.length ? '<option value="">Select supplier</option>' : '') + list.map(s => `<option value="${escapeHTML(s)}">${escapeHTML(s)}</option>`).join('') + '<option value="__NEW__">+ Add New Supplier...</option>';
        if (selectedValue && list.includes(selectedValue)) {
          modalEl.value = selectedValue;
        } else if (list.length) {
          modalEl.value = '';
        }
        const newSupplier = byId('f-supplier-new');
        const addingSupplier = modalEl.value === '__NEW__';
        newSupplier.classList.toggle('hidden', !addingSupplier);
        newSupplier.required = addingSupplier;
        newSupplier.value = '';
      }

      function getFiltered() {
        const q = (document.getElementById('filter-search').value || '').toLowerCase().trim();
        const sup = document.getElementById('filter-supplier').value;
        const mode = document.getElementById('filter-mode').value;
        const pay = document.getElementById('filter-pay').value;
        const priority = byId('filter-attention').value, today = workDate();
        return orders.filter(o => {
          if (priority !== 'all') {
            const flags = attention(o,today);
            if (priority === 'any' ? !Object.values(flags).some(Boolean) : !flags[priority]) return false;
          }
          if (sup !== 'ALL' && o.supplier !== sup) return false;
          if (mode !== 'ALL' && !(o.split?.legs.length ? o.split.legs.some(leg => leg.mode === mode) : o.mode === mode)) return false;
          const ex = document.getElementById('filter-exemption').value;
          if (ex !== 'ALL' && (o.exemption || 'No Delay') !== ex) return false;
          if (pay !== 'ALL' && o.paid !== pay) return false;
          if (q) {
            const hay = `${o.ypo} ${o.focus} ${o.supplier} ${o.payment} ${o.carrier} ${o.buyer || ''} ${o.followUpOwner || ''} ${o.nextAction || ''}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });
      }

      function renderKPIs() {
        // Count actual split modes from legs; unscheduled split orders have no booked mode.
        const byMode = mode => orders.filter(o => o.split ? o.split.legs.some(leg => leg.mode === mode) : o.mode === mode).length;
        const sea = byMode('SEA'), air = byMode('AIR'), courier = byMode('COU');
        const active = orders.filter(o => o.split ? balance(o.split).shipped > balance(o.split).received :
          o.status === 'In Transit' || o.status === 'Customs / Port').length;
        document.getElementById('kpi-total').textContent = orders.length;
        document.getElementById('kpi-modes').textContent = `${sea} SEA • ${air} AIR • ${courier} COU`;
        document.getElementById('kpi-active').textContent = active;
      }

      function renderTable() {
        const rows = getFiltered(), today = workDate();
        renderDashboard(today);
        const tbody = document.getElementById('orders-tbody');
        const empty = document.getElementById('orders-empty');

        if (!rows.length) {
          tbody.innerHTML = '';
          empty.classList.remove('hidden');
          return;
        }
        empty.classList.add('hidden');

        tbody.innerHTML = rows.map(o => {
          const modeStyle = o.mode === 'Sea'
            ? 'bg-sky-50 text-sky-700'
            : o.mode === 'Air'
              ? 'bg-amber-50 text-amber-700'
              : 'bg-purple-50 text-purple-700';
          const payColor = o.paid === 'Paid'
            ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
            : 'bg-rose-50 text-rose-800 border-rose-300';

          return `
            <tr class="hover:bg-slate-50 transition">
              <td class="py-2 px-1 text-xs font-semibold text-slate-900 whitespace-nowrap">${escapeHTML(o.ypo)}</td>
              <td class="py-2 px-1 whitespace-nowrap">
                <input type="text" data-action="focus" data-id="${escapeHTML(o.id)}" value="${escapeHTML(o.focus)}" placeholder="—" class="w-[82px] font-mono text-[11px] text-slate-700 px-1 py-0.5 rounded border border-transparent hover:border-slate-200 focus:border-blue-400 focus:bg-white bg-transparent focus:outline-none" />
              </td>
              <td class="py-2 px-1 text-slate-800 text-[11px] font-medium max-w-[110px] leading-tight">${escapeHTML(o.supplier)}</td>
              <td class="py-2 px-1 whitespace-nowrap">
                <input type="date" aria-label="Ready Date for ${escapeHTML(o.ypo)}" data-action="ready-date" data-id="${escapeHTML(o.id)}" value="${escapeHTML(o.readyDate)}" max="9999-12-31" class="w-[126px] px-1 py-1 text-[11px] text-slate-700 border border-slate-200 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-500" />
              </td>
              <td class="py-2 px-1 whitespace-nowrap">
                <select data-action="payment-mode" data-id="${escapeHTML(o.id)}" title="${o.paid === 'Paid' ? 'OK (Paid)' : 'Unpaid'} — change in Edit" class="text-[11px] font-semibold px-1 py-1 rounded-md border ${payColor} max-w-[108px] focus:outline-none focus:ring-2 focus:ring-blue-500">
                  <option value="L/C 60 Days" ${o.payment === 'L/C 60 Days' ? 'selected' : ''}>L/C 60 Days</option>
                  <option value="L/C at Sight" ${o.payment === 'L/C at Sight' ? 'selected' : ''}>L/C at Sight</option>
                  <option value="TT 30% Adv / 70% BL" ${o.payment === 'TT 30% Adv / 70% BL' ? 'selected' : ''}>TT 30% Adv / 70% BL</option>
                  <option value="DP at Sight" ${o.payment === 'DP at Sight' ? 'selected' : ''}>DP at Sight</option>
                  <option value="Net 45 Days" ${o.payment === 'Net 45 Days' ? 'selected' : ''}>Net 45 Days</option>
                </select>
              </td>
              <td class="py-2 px-1 whitespace-nowrap">
                <div class="text-[11px] font-medium text-slate-800">${escapeHTML(o.buyer || '—')}</div>
              </td>
              <td class="py-2 px-1 whitespace-nowrap">
                ${o.split ? `<span title="See modes in Shipments">${escapeHTML([...new Set(o.split.legs.map(leg => leg.mode))].join(" / ") || "Not scheduled")}</span>` : `<select data-action="ship-mode" data-id="${escapeHTML(o.id)}" class="text-[11px] font-semibold px-1 py-1 rounded-md border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500">
                  <option value="SEA" ${o.mode === 'SEA' ? 'selected' : ''}>SEA</option>
                  <option value="AIR" ${o.mode === 'AIR' ? 'selected' : ''}>AIR</option>
                  <option value="COU" ${o.mode === 'COU' ? 'selected' : ''}>COU</option>
                </select>`}
              </td>
              <td class="py-2 px-1 whitespace-nowrap">
                ${o.split ? `<span title="See dates in Shipments">${o.split.legs.some(leg=>validMilestone(leg.etd))?'By shipment':'Not scheduled'}</span>` : `<div class="relative inline-flex items-center justify-between gap-1 px-1.5 py-1 rounded border border-slate-200 bg-white text-[11px] text-slate-700 w-[76px] hover:border-blue-400">
                  <span>${formatDDMMYY(o.etd)}</span>
                  <i data-lucide="calendar" class="w-3 h-3 text-slate-400 shrink-0"></i>
                  <input type="date" data-action="etd" data-id="${escapeHTML(o.id)}" value="${escapeHTML(o.etd)}" class="opacity-0 absolute inset-0 w-full h-full cursor-pointer" />
                </div>`}
              </td>
              <td class="py-2 px-1 whitespace-nowrap">
                ${o.split ? `<span title="See dates in Shipments">${o.split.legs.some(leg=>validMilestone(leg.eta))?'By shipment':'Not scheduled'}</span>` : `<div title="${(o.exemption && o.exemption !== 'No Delay') ? 'Delayed +' + (o.delayDays || 0) + 'd (' + escapeHTML(o.exemption) + ')' : 'On Schedule'}" class="relative inline-flex items-center justify-between gap-1 px-1.5 py-1 rounded border ${(o.exemption && o.exemption !== 'No Delay') ? 'border-rose-400 bg-rose-50 text-rose-700' : 'border-slate-200 bg-white text-slate-800'} text-[11px] font-semibold w-[76px] hover:border-blue-400">
                  <span>${formatDDMMYY(o.eta)}</span>
                  <i data-lucide="calendar" class="w-3 h-3 ${(o.exemption && o.exemption !== 'No Delay') ? 'text-rose-500' : 'text-slate-400'} shrink-0"></i>
                  <input type="date" data-action="eta" data-id="${escapeHTML(o.id)}" value="${escapeHTML(o.eta)}" class="opacity-0 absolute inset-0 w-full h-full cursor-pointer" />
                </div>`}
              </td>
              <td class="py-2 px-1 whitespace-nowrap">
                <div class="relative inline-flex items-center justify-between gap-1 px-1.5 py-1 rounded border border-slate-200 bg-white text-[11px] text-slate-700 w-[76px] hover:border-blue-400">
                  <span>${formatDDMMYY(o.inHouse)}</span>
                  <i data-lucide="calendar" class="w-3 h-3 text-slate-400 shrink-0"></i>
                  <input type="date" data-action="inhouse" data-id="${escapeHTML(o.id)}" value="${escapeHTML(o.inHouse)}" class="opacity-0 absolute inset-0 w-full h-full cursor-pointer" />
                </div>
              </td>
              <td class="py-2 px-1 whitespace-nowrap">
                <div class="flex items-center gap-1">
                  <select data-action="exemption" data-id="${escapeHTML(o.id)}" class="text-[11px] font-medium px-1 py-1 rounded-md border border-slate-200 bg-white max-w-[100px] focus:outline-none focus:ring-2 focus:ring-blue-500">
                    <option value="No Delay" ${(o.exemption || 'No Delay') === 'No Delay' ? 'selected' : ''}>No Delay</option>
                    <option value="Supplier Production Delay" ${o.exemption === 'Supplier Production Delay' ? 'selected' : ''}>Supplier Production Delay</option>
                    <option value="Vessel Delay" ${o.exemption === 'Vessel Delay' ? 'selected' : ''}>Vessel Delay</option>
                    <option value="Flight Delay" ${o.exemption === 'Flight Delay' ? 'selected' : ''}>Flight Delay</option>
                    <option value="Port / Customs Congestion" ${o.exemption === 'Port / Customs Congestion' ? 'selected' : ''}>Port / Customs Congestion</option>
                    <option value="Missing / Late Docs" ${o.exemption === 'Missing / Late Docs' ? 'selected' : ''}>Missing / Late Docs</option>
                    <option value="Payment / L/C Hold" ${o.exemption === 'Payment / L/C Hold' ? 'selected' : ''}>Payment / L/C Hold</option>
                    <option value="Bad Weather" ${o.exemption === 'Bad Weather' ? 'selected' : ''}>Bad Weather</option>
                  </select>
                  ${renderExemptionDaysControl(o)}
                </div>
              </td>
              <td class="py-2 px-1 whitespace-nowrap">
                <select data-action="carrier" data-id="${escapeHTML(o.id)}" class="text-[11px] font-medium px-1 py-1 rounded-md border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500">
                  ${getCarrierOptions(o.mode, o.carrier)}
                </select>
              </td>

              <td class="py-2 px-1 whitespace-nowrap">
                ${o.split ? `<span class="work-pill">${shipmentStatus(o)}</span>` : `<select data-action="status" data-id="${escapeHTML(o.id)}" class="text-[11px] font-medium px-1 py-1 rounded-md border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500">
                  <option value="In Production" ${o.status === 'In Production' ? 'selected' : ''}>In Production</option>
                  <option value="In Transit" ${o.status === 'In Transit' ? 'selected' : ''}>In Transit</option>
                  <option value="Customs / Port" ${o.status === 'Customs / Port' ? 'selected' : ''}>Customs / Port</option>
                  <option value="Delivered" ${o.status === 'Delivered' ? 'selected' : ''}>Delivered</option>
                </select>`}
              </td>
              <td class="py-2 px-1 text-xs work-wrap">
                ${Object.entries(attention(o,today)).filter(([,yes]) => yes).map(([key]) => '<span class="work-pill '+(key==='late'?'work-red':'work-amber')+'">' + attentionLabels[key] + '</span>').join('')}
                ${o.followUpOwner ? '<div class="font-semibold">' + escapeHTML(o.followUpOwner) + '</div>' : ''}
                ${o.nextAction ? '<div>' + escapeHTML(o.nextAction) + '</div>' : ''}
              </td>
              <td class="py-2 px-1 text-right whitespace-nowrap">
                <button type="button" data-action="split" data-id="${escapeHTML(o.id)}" aria-label="Shipments for ${escapeHTML(o.ypo)}" class="mr-1.5 text-xs font-semibold text-blue-700 underline">Shipments${o.split ? ' (' + o.split.legs.length + ')' : ''}</button>
                <button type="button" data-action="documents" data-id="${escapeHTML(o.id)}" class="mr-1.5 text-xs font-semibold text-blue-700 underline">Documents</button>
                ${o.split ? `<small data-split-display>${kg(balance(o.split).open)} outstanding</small>` : ''}
                ${teamAdditions ? `<button type="button" data-action="history" data-id="${escapeHTML(o.id)}" class="mr-1.5 text-[11px] font-medium text-blue-700">History</button>` : ''}
                <button type="button" data-action="edit" data-id="${escapeHTML(o.id)}" class="text-[11px] text-blue-600 hover:text-blue-800 font-medium mr-1.5">Edit</button>
                <button type="button" data-action="delete" data-id="${escapeHTML(o.id)}" class="text-[11px] text-rose-600 hover:text-rose-800 font-medium">Del</button>
              </td>
            </tr>
          `;
        }).join('');
        controls();
        window.YDT_DOCUMENTS?.paintCounts();
      }

      function renderAll() {
        populateSupplierDropdowns();
        renderKPIs();
        renderTable();
        if (typeof lucide !== 'undefined') lucide.createIcons();
        controls();
      }

      function openModal(item) {
        if (!mayEdit()) return;
        modalRevision = cloudRevision;
        document.getElementById('modal-title').textContent = item ? `Edit ${item.ypo}` : 'Add Yarn Order';
        document.getElementById('f-id').value = item ? item.id : '';
        document.getElementById('f-ypo').value = item ? item.ypo : '';
        document.getElementById('f-focus').value = item ? item.focus : '';
        populateSupplierDropdowns(item ? item.supplier : null);
        const origin = byId('f-origin');
        const savedOrigin = item?.origin || '';
        // Never guess a country from a supplier name or from this import.
        origin.value = savedOrigin && ![...origin.options].some(option => option.value === savedOrigin)
          ? 'OTHER' : savedOrigin;
        byId('f-ready-date').value = item?.readyDate || '';
        document.getElementById('f-payment').value = item ? item.payment : 'L/C 60 Days';
        document.getElementById('f-mode').value = item ? item.mode : 'SEA';
        populateModalCarrier(item ? item.mode : 'SEA', item ? item.carrier : 'MSC');
        document.getElementById('f-etd').value = item ? item.etd : '';
        document.getElementById('f-eta').value = item ? item.eta : '';
        document.getElementById('f-inhouse').value = item ? (item.inHouse || '') : '';
        document.getElementById('f-exemption').value = item ? (item.exemption || 'No Delay') : 'No Delay';
        document.getElementById('f-status').value = item ? item.status : 'In Production';
        document.getElementById('f-status').disabled = Boolean(item?.split);
        document.getElementById('f-status').title = item?.split ? 'Tracked from received quantity in Shipments' : '';
        document.getElementById('f-buyer').value = item ? (item.buyer || '') : '';
        document.getElementById('f-usd').value = item ? item.usd : '';
        document.getElementById('f-paid').value = item ? item.paid : 'Pending';
        byId('f-follow-up-owner').value = item?.followUpOwner || '';
        byId('f-next-action').value = item?.nextAction || '';
        document.getElementById('order-modal').classList.remove('hidden');
      }

      function closeModal() {
        document.getElementById('order-modal').classList.add('hidden');
      }

      function exportXLSX() {
        const rows = getFiltered().map(o => ({
          'YPO Ref': o.ypo,
          'FOCUS Ref': o.focus,
          'Supplier': o.supplier,
          'Ready Date': o.readyDate || '',
          'Mode of Payment': o.payment,
          'Origin': o.origin ?? '',
          'Mode': o.mode,
          'ETD': o.etd || '',
          'ETA': o.eta || '',
          'In House': o.inHouse || '',
          'Exemptions': o.exemption || 'No Delay',
          'Liner / Airline / Courier': o.carrier,
          'Buyer Name': o.buyer || '',
          'Invoice Value (USD)': Number(o.usd || 0),
          'Payment Status': o.paid,
          'Shipment Status': shipmentStatus(o),
          'Ordered (kg)': o.split ? o.split.orderedGrams / 1000 : '',
          'Shipped (kg)': o.split ? balance(o.split).shipped / 1000 : '',
          'Received (kg)': o.split ? balance(o.split).received / 1000 : '',
          'Outstanding (kg)': o.split ? balance(o.split).open / 1000 : '',
          ...(teamAdditions ? {'Follow-up Owner': o.followUpOwner || '', 'Next Action': o.nextAction || ''} : {})
        }));
        if (typeof XLSX !== 'undefined') {
          const wb = XLSX.utils.book_new();
          XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Yarn_Imports');
          const legs = getFiltered().flatMap(order => (order.split?.legs || []).map(leg => ({
            'YPO Ref':order.ypo, 'Order ID':order.id, 'Shipment Ref':leg.ref, Mode:leg.mode, ETD:leg.etd, ETA:leg.eta,
            'Shipped (kg)':leg.shippedGrams / 1000, 'Received (kg)':leg.receivedGrams / 1000
          })));
          if (legs.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(legs), 'Split Shipments');
          XLSX.writeFile(wb, 'Flexknit_Yarn_Imports.xlsx');
          showToast('Exported Flexknit_Yarn_Imports.xlsx');
        } else {
          const headers = Object.keys(rows[0] || {});
          const csv = [headers.join(','), ...rows.map(r => headers.map(h => window.YDT_SAFETY.csvField(r[h])).join(','))].join('\n');
          const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = 'Flexknit_Yarn_Imports.csv';
          a.click();
          URL.revokeObjectURL(url);
          showToast('Exported Flexknit_Yarn_Imports.csv');
        }
      }

      function importDate(cell, date1904) {
        if (cell === '' || cell == null) return '';
        let value;
        if (typeof cell === 'number') {
          const decoded = XLSX.SSF.parse_date_code(cell, {date1904});
          if (decoded) value = String(decoded.y).padStart(4,'0') + '-' + String(decoded.m).padStart(2,'0') + '-' + String(decoded.d).padStart(2,'0');
        } else {
          const text = String(cell).trim();
          if (/^\d{4}-\d{2}-\d{2}$/.test(text)) value = text;
          else {
            const legacy = text.match(/^(\d{2})\/(\d{2})\/(\d{2}|\d{4})$/);
            if (legacy) value = (legacy[3].length === 2 ? '20' : '') + legacy[3] + '-' + legacy[2] + '-' + legacy[1];
          }
        }
        const date = value && new Date(value + 'T00:00:00Z');
        if (!date || !Number.isFinite(date.valueOf()) || date.toISOString().slice(0,10) !== value) throw new Error('Invalid date');
        return value;
      }

      window.YDT_DOCUMENTS = window.createYDTDocuments({
        cloud, getOrders: () => orders, getRole: () => mfaReady && activeUser ? cloudRole : null,
        getEpoch: () => epoch, onError: showToast
      });
      document.getElementById('btn-add-import').addEventListener('click', () => openModal(null));
      document.getElementById('btn-close-modal').addEventListener('click', closeModal);
      document.getElementById('btn-cancel-modal').addEventListener('click', closeModal);
      document.getElementById('btn-export-xlsx').addEventListener('click', exportXLSX);

      document.getElementById('btn-fullscreen').addEventListener('click', () => {
        try {
          if (!document.fullscreenElement) document.documentElement.requestFullscreen();
          else document.exitFullscreen();
        } catch (e) {}
      });

      document.getElementById('btn-import-xlsx').addEventListener('click', () => {
        if (!mayEdit()) return;
        document.getElementById('input-import-file').click();
      });

      document.getElementById('input-import-file').addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file || typeof XLSX === 'undefined' || !mayEdit()) return;
        const expected = cloudRevision;
        const ticket = epoch;
        try {window.YDT_SAFETY.spreadsheet(file);}
        catch(error) {showToast(error.message);e.target.value='';return;}
        const reader = new FileReader();
        reader.onerror = () => {showToast('Could not read the spreadsheet.');e.target.value='';};
        reader.onload = async (evt) => {
          if (ticket !== epoch || !mayEdit()) return;
          try {
            const {wb,rows} = window.YDT_SAFETY.readSheet(XLSX,evt.target.result,file);
            const date1904 = Boolean(wb.Workbook?.WBProps?.date1904);
            if (!rows.length) { showToast('No rows found'); return; }
            if (wb.Sheets['Split Shipments'] || rows.some(row => row['Ordered (kg)'] != null && row['Ordered (kg)'] !== '')) {
              showToast('Use a full JSON backup to restore split shipments. This Excel report was not imported.');
              e.target.value = '';
              return;
            }
            const imported = rows.map((r, i) => ({
              id: crypto.randomUUID(),
              ypo: String(r['YPO Ref'] || r['YPO'] || r['PO'] || '').trim(),
              focus: String(r['FOCUS Ref'] || r['FOCUS'] || '').trim(),
              supplier: String(r['Supplier'] || '').trim(),
              readyDate: importDate(r['Ready Date'], date1904),
              origin: String(r['Origin'] ?? '').trim(),
              payment: String(r['Mode of Payment'] || r['Payment'] || 'L/C 60 Days').trim(),
              mode: String(r['Mode'] || 'SEA').trim().slice(0, 3).toUpperCase(),
              etd: importDate(r['ETD'], date1904),
              eta: importDate(r['ETA'], date1904),
              inHouse: importDate(r['In House'] || r['InHouse'], date1904),
              exemption: String(r['Exemptions'] || r['Exemption'] || 'No Delay').trim(),
              carrier: String(r['Liner / Airline / Courier'] || r['Carrier'] || '').trim(),
              buyer: String(r['Buyer Name'] || r['Buyer'] || '').trim(),
              usd: Number(r['Invoice Value (USD)'] || r['USD'] || 0) || 0,
              paid: String(r['Payment Status'] || '').toLowerCase() === 'paid' ? 'Paid' : 'Pending',
              status: String(r['Shipment Status'] || 'In Production').trim(),
              ...(teamAdditions ? {followUpOwner: String(r['Follow-up Owner'] || '').trim().slice(0,254),
                nextAction: String(r['Next Action'] || '').trim().slice(0,300)} : {})
            }));
            if (!window.YDT_SAFETY.confirmImport(orders,imported)) return;
            if (await replaceOrders([...imported, ...orders], expected)) {
              showToast(`Imported ${imported.length} order(s)`);
            }
          } catch (err) {
            showToast(err instanceof Error && err.message ? 'Import not saved. ' + err.message.slice(0,180) : 'Import not saved. Check the spreadsheet.');
          } finally {
            e.target.value = '';
          }
        };
        reader.readAsArrayBuffer(file);
      });

      const dataTools = document.getElementById('data-tools');
      const backupInput = document.getElementById('input-backup-file');

      document.getElementById('btn-backup').addEventListener('click', () => {
        dataTools.open = false;
        downloadBackup();
      });

      document.getElementById('btn-restore').addEventListener('click', () => {
        dataTools.open = false;
        backupInput.click();
      });

      byId('btn-migrate').addEventListener('click', async () => {
        dataTools.open = false;
        if (!isAdmin() || !mayEdit() || cloudRevision !== 0 || orders.length) return;
        let previous;
        try {
          const raw = localStorage.getItem('flexknit_simple_orders_v9');
          const oldOrders = raw ? JSON.parse(raw) : [];
          previous = readBackup(JSON.stringify({format:'fleximp-orders',version:1,orders:oldOrders}));
        } catch {
          showToast('The old browser data could not be read. Nothing was uploaded.');
          return;
        }
        if (!previous.length) {
          showToast('No saved orders found in this browser. Nothing was uploaded.');
          return;
        }
        if (!window.confirm('Upload ' + previous.length + ' old order(s), which may include sample data, to the shared workspace? This does not erase the browser copy.')) return;
        if (await replaceOrders(previous, 0)) showToast('Previous browser orders imported');
      });

      backupInput.addEventListener('change', async () => {
        const file = backupInput.files?.[0];
        backupInput.value = '';
        if (!file || !mayEdit() || !isAdmin()) return;
        const expected = cloudRevision;
        const ticket = epoch;
        let restored;
        try {
          window.YDT_SAFETY.backup(file);
          restored = readBackup(await file.text());
          if (restored.length > 5000) throw Error('Too many backup rows');
        } catch (error) {
          showToast(error instanceof Error && /Unsaved copies|split shipments/.test(error.message) ? error.message : 'This is not a valid backup. No orders were changed.');
          return;
        }
        if (ticket !== epoch || !mayEdit() || !isAdmin()) return;
        if (!window.confirm('Replace all ' + orders.length + ' current order(s) with ' + restored.length + ' order(s) from this backup? Download a backup first if you want to keep your current orders.')) return;
        if (orders.length) downloadBackup(orders,'before-restore');
        if (await replaceOrders(restored, expected)) showToast('Restored ' + restored.length + ' order(s)');
      });

      ['filter-search', 'filter-supplier', 'filter-mode', 'filter-exemption', 'filter-pay', 'filter-attention'].forEach(id => {
        document.getElementById(id).addEventListener('input', renderTable);
        document.getElementById(id).addEventListener('change', renderTable);
      });

      byId('orders-tbody').addEventListener('click', async event => {
        const button = event.target.closest('button[data-action]');
        if (!button || !cloudRole) return;
        const order = orders.find(x => x.id === button.dataset.id);
        if (!order) return;
        if (button.dataset.action === 'documents') { window.YDT_DOCUMENTS?.open(order.id); return; }
        if (button.dataset.action === 'history') { await openHistory(order); return; }
        if (button.dataset.action === 'split') { openSplit(order); return; }
        if (!mayEdit()) return;
        if (button.dataset.action === 'edit') openModal(order);
        if (button.dataset.action === 'delete' && isAdmin() &&
            window.confirm('Delete order ' + order.ypo + ' for the entire team?')) {
          if (await replaceOrders(orders.filter(x => x.id !== order.id))) showToast('Order removed');
        }
      });

      document.getElementById('f-mode').addEventListener('change', (e) => {
        populateModalCarrier(e.target.value, null);
      });

      document.getElementById('f-supplier').addEventListener('change', (e) => {
        const newInp = document.getElementById('f-supplier-new');
        if (e.target.value === '__NEW__') {
          newInp.classList.remove('hidden');
          newInp.required = true;
          newInp.focus();
        } else {
          newInp.classList.add('hidden');
          newInp.required = false;
        }
        byId('f-origin').value = ''; // New supplier selection never assigns a country automatically.
      });

      byId('orders-tbody').addEventListener('change', async event => {
        const input = event.target.closest('select[data-action], input[data-action]');
        if (!input || !mayEdit()) return;
        const original = orders.find(x => x.id === input.dataset.id);
        if (!original) return;
        const order = {...original};
        const value = input.value;
        const action = input.dataset.action;
        const simple = {focus: 'focus', etd: 'etd', inhouse: 'inHouse', status: 'status',
          'payment-mode': 'payment', carrier: 'carrier'};
        if (action === 'ready-date') {
          try { order.readyDate = importDate(value); }
          catch { input.value = original.readyDate || ''; showToast('Enter a valid Ready Date'); return; }
        } else if (Object.hasOwn(simple, action)) order[simple[action]] = value.trim();
        else if (action === 'eta') {
          order.eta = value;
          order.baseEta = addDays(value, -(Number(order.delayDays) || 0));
        } else if (action === 'exemption' || action === 'delay-days') {
          const previousDelay = Number(order.delayDays) || 0;
          if (!order.baseEta) order.baseEta = addDays(order.eta, -previousDelay);
          if (action === 'exemption') {
            order.exemption = value;
            order.delayDays = Object.hasOwn(EXEMPTION_RULES, value) ? EXEMPTION_RULES[value].defaultDays : 0;
          } else order.delayDays = Math.max(0, Math.min(90, Math.trunc(Number(value) || 0)));
          order.eta = addDays(order.baseEta, order.delayDays);
        } else if (action === 'ship-mode') {
          if (!Object.hasOwn(CARRIERS_BY_MODE,value)) return;
          order.mode = value;
          if (!CARRIERS_BY_MODE[value].includes(order.carrier)) order.carrier = CARRIERS_BY_MODE[value][0];
        } else return;
        if (await replaceOrders(orders.map(x=>x.id === order.id ? order : x))) showToast('Order synced');
        else if (cloudRole) { renderTable(); controls(); }
      });

      document.getElementById('order-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!mayEdit()) return;
        const id = document.getElementById('f-id').value;
        const previous = orders.find(x => x.id === id);
        const rec = {
          id: id || crypto.randomUUID(),
          ypo: document.getElementById('f-ypo').value.trim(),
          focus: document.getElementById('f-focus').value.trim(),
          supplier: document.getElementById('f-supplier').value === '__NEW__' ? document.getElementById('f-supplier-new').value.trim() : document.getElementById('f-supplier').value.trim(),
          origin: byId('f-origin').value === 'OTHER' && previous?.origin &&
            ![...byId('f-origin').options].some(o => o.value === previous.origin) ? previous.origin : byId('f-origin').value,
          payment: document.getElementById('f-payment').value,
          readyDate: byId('f-ready-date').value,
          mode: document.getElementById('f-mode').value,
          etd: document.getElementById('f-etd').value,
          delayDays: (EXEMPTION_RULES[document.getElementById('f-exemption').value] || EXEMPTION_RULES['No Delay']).defaultDays,
          baseEta: document.getElementById('f-eta').value,
          eta: (!id && document.getElementById('f-exemption').value !== 'No Delay') ? addDays(document.getElementById('f-eta').value, (EXEMPTION_RULES[document.getElementById('f-exemption').value] || EXEMPTION_RULES['No Delay']).defaultDays) : document.getElementById('f-eta').value,
          inHouse: document.getElementById('f-inhouse').value,
          exemption: document.getElementById('f-exemption').value,
          carrier: document.getElementById('f-carrier').value.trim(),
          buyer: document.getElementById('f-buyer').value.trim(),
          usd: Number(document.getElementById('f-usd').value) || 0,
          status: document.getElementById('f-status').value,
          paid: document.getElementById('f-paid').value,
          ...(teamAdditions ? {followUpOwner: byId('f-follow-up-owner').value.trim(),
            nextAction: byId('f-next-action').value.trim()} : {})
        };
        if (previous && previous.eta === rec.eta && previous.exemption === rec.exemption) {
          rec.delayDays = previous.delayDays || 0;
          rec.baseEta = previous.baseEta || addDays(rec.eta, -rec.delayDays);
        } else if (previous) rec.baseEta = addDays(rec.eta, -rec.delayDays);
        if (previous?.split) rec.split = previous.split;
        const nextOrders = id ? orders.map(x => x.id === id ? rec : x) : [rec, ...orders];
        if (!await replaceOrders(nextOrders, modalRevision)) return;
        closeModal();
        showToast(id ? `Updated ${rec.ypo}` : `Added ${rec.ypo}`);
      });

      renderAll();
      startCloud();
    })();

