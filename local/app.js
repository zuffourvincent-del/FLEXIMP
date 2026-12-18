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
      const SUPPLIER_ORIGIN = Object.create(null);
      const CARRIERS_BY_MODE = {
        SEA: ['MSC', 'MSK', 'CMA', 'PIL', 'UAFL'],
        AIR: ['AF', 'MK', 'TK', 'EK', 'ET', 'SS', 'UU', 'KE', '4Z'],
        COU: ['DHL', 'FedEx', 'UPS', 'TNT']
      };
      // This edition never contacts the team service or alters the original tracker.
      const STORAGE_KEY = 'fleximp_local_orders_v1';
      const teamAdditions = true;
      for (const el of document.querySelectorAll('[data-team-addition]')) el.hidden = false;
      const byId = id => document.getElementById(id);
      const mayEdit = () => !saving && revision !== null;
      const syncStatus = message => { byId('sync-status').textContent = message; };
      let revision = null, saving = false, modalRevision = null;
      let unsavedOrders = null, orders = [];

      const workDateFormatter = new Intl.DateTimeFormat('en', {
        timeZone: 'Indian/Antananarivo', year: 'numeric', month: '2-digit', day: '2-digit'
      });
      function workDate() {
        const parts = Object.fromEntries(workDateFormatter.formatToParts(new Date()).map(p => [p.type, p.value]));
        return [parts.year, parts.month, parts.day].join('-');
      }

      function attention(order, today) {
        const delivered = order.status === 'Delivered';
        const dates = order.status === 'In Production' ? [order.etd, order.eta, order.inHouse] : [order.eta, order.inHouse];
        return {
          late: !delivered && dates.some(date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && date < today),
          unpaid: order.paid === 'Pending',
          missing: teamAdditions && !delivered && (!String(order.followUpOwner ?? '').trim() || !String(order.nextAction ?? '').trim())
        };
      }
      const attentionLabels = {late: 'Overdue', unpaid: 'Unpaid', missing: 'Follow-up missing'};

      function controls() {
        byId('btn-restore').disabled = !mayEdit();
        byId('btn-migrate').classList.toggle('hidden', revision !== 0 || orders.length !== 0);
        byId('btn-migrate').disabled = !mayEdit();
        byId('save-recovery').classList.toggle('hidden', !unsavedOrders);
        for (const id of ['btn-add-import','btn-import-xlsx']) byId(id).disabled = !mayEdit();
        for (const el of byId('orders-tbody').querySelectorAll('[data-action]')) el.disabled = !mayEdit();
        byId('order-form').querySelector('[type=submit]').disabled = !mayEdit();
      }

      function readLocal() {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw === null) return {revision:0, orders:[]};
        const state = JSON.parse(raw);
        if (!Number.isSafeInteger(state.revision) || state.revision < 1) throw new Error('Invalid saved revision');
        return {revision:state.revision, orders:readBackup(raw)};
      }

      function applyLocal(state) {
        revision = state.revision;
        orders = state.orders;
        renderAll();
        syncStatus('Saved on this browser only · no team sync');
      }

      function reloadLocal() {
        try { applyLocal(readLocal()); }
        catch {
          revision = null;
          controls();
          syncStatus('Browser storage unavailable or unreadable. No orders were changed.');
        }
      }

      async function replaceOrders(nextOrders, expected = revision) {
        if (!mayEdit()) return false;
        saving = true;
        controls();
        const write = () => {
          const current = readLocal();
          if (current.revision !== expected || revision !== expected) {
            unsavedOrders = nextOrders;
            applyLocal(current);
            showToast('A newer copy was saved in this browser. Review it before saving again.');
            return false;
          }
          const next = {format:'fleximp-orders', version:1, revision:expected+1, orders:nextOrders};
          localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
          unsavedOrders = null;
          applyLocal(next);
          return true;
        };
        try {
          return navigator.locks ? await navigator.locks.request(STORAGE_KEY, write) : write();
        } catch {
          unsavedOrders = nextOrders;
          syncStatus('Could not save in this browser. Download your unsaved copy.');
          showToast('Not saved. Check available browser storage.');
          return false;
        } finally {
          saving = false;
          controls();
        }
      }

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
          if (Object.hasOwn(order,'split')) throw Error('This backup contains split shipments. Restore it in the shared tracker.');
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
        const fromOrders = orders.map(o => o.supplier).filter(Boolean);
        return [...new Set(fromOrders)].sort();
      }

      function populateSupplierDropdowns(selectedValue) {
        const list = getSuppliersList();
        const filterEl = document.getElementById('filter-supplier');
        const prevFilter = filterEl.value;
        filterEl.innerHTML = '<option value="ALL">All Suppliers</option>' + list.map(s => `<option value="${escapeHTML(s)}">${escapeHTML(s)}</option>`).join('');
        if (prevFilter && (prevFilter === 'ALL' || list.includes(prevFilter))) filterEl.value = prevFilter;

        if (selectedValue === undefined && !byId('order-modal').classList.contains('hidden')) return;
        const modalEl = document.getElementById('f-supplier');
        modalEl.innerHTML = list.map(s => `<option value="${escapeHTML(s)}">${escapeHTML(s)}</option>`).join('') + '<option value="__NEW__">+ Add New Supplier...</option>';
        if (selectedValue && list.includes(selectedValue)) {
          modalEl.value = selectedValue;
        } else if (list.length) {
          modalEl.value = list[0];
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
          if (mode !== 'ALL' && o.mode !== mode) return false;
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
        const sea = orders.filter(o => o.mode === 'SEA').length;
        const air = orders.filter(o => o.mode === 'AIR').length;
        const courier = orders.filter(o => o.mode === 'COU').length;
        const active = orders.filter(o => o.status === 'In Transit' || o.status === 'Customs / Port').length;
        document.getElementById('kpi-total').textContent = orders.length;
        document.getElementById('kpi-modes').textContent = `${sea} SEA • ${air} AIR • ${courier} COU`;
        document.getElementById('kpi-active').textContent = active;
      }

      function renderTable() {
        const rows = getFiltered(), today = workDate();
        const count = orders.filter(order => Object.values(attention(order,today)).some(Boolean)).length;
        byId('attention-count').textContent = count ? '(' + count + ')' : '';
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
                <select data-action="ship-mode" data-id="${escapeHTML(o.id)}" class="text-[11px] font-semibold px-1 py-1 rounded-md border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500">
                  <option value="SEA" ${o.mode === 'SEA' ? 'selected' : ''}>SEA</option>
                  <option value="AIR" ${o.mode === 'AIR' ? 'selected' : ''}>AIR</option>
                  <option value="COU" ${o.mode === 'COU' ? 'selected' : ''}>COU</option>
                </select>
              </td>
              <td class="py-2 px-1 whitespace-nowrap">
                <div class="relative inline-flex items-center justify-between gap-1 px-1.5 py-1 rounded border border-slate-200 bg-white text-[11px] text-slate-700 w-[76px] hover:border-blue-400">
                  <span>${formatDDMMYY(o.etd)}</span>
                  <i data-lucide="calendar" class="w-3 h-3 text-slate-400 shrink-0"></i>
                  <input type="date" data-action="etd" data-id="${escapeHTML(o.id)}" value="${escapeHTML(o.etd)}" class="opacity-0 absolute inset-0 w-full h-full cursor-pointer" />
                </div>
              </td>
              <td class="py-2 px-1 whitespace-nowrap">
                <div title="${(o.exemption && o.exemption !== 'No Delay') ? 'Delayed +' + (o.delayDays || 0) + 'd (' + escapeHTML(o.exemption) + ')' : 'On Schedule'}" class="relative inline-flex items-center justify-between gap-1 px-1.5 py-1 rounded border ${(o.exemption && o.exemption !== 'No Delay') ? 'border-rose-400 bg-rose-50 text-rose-700' : 'border-slate-200 bg-white text-slate-800'} text-[11px] font-semibold w-[76px] hover:border-blue-400">
                  <span>${formatDDMMYY(o.eta)}</span>
                  <i data-lucide="calendar" class="w-3 h-3 ${(o.exemption && o.exemption !== 'No Delay') ? 'text-rose-500' : 'text-slate-400'} shrink-0"></i>
                  <input type="date" data-action="eta" data-id="${escapeHTML(o.id)}" value="${escapeHTML(o.eta)}" class="opacity-0 absolute inset-0 w-full h-full cursor-pointer" />
                </div>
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
                <select data-action="status" data-id="${escapeHTML(o.id)}" class="text-[11px] font-medium px-1 py-1 rounded-md border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500">
                  <option value="In Production" ${o.status === 'In Production' ? 'selected' : ''}>In Production</option>
                  <option value="In Transit" ${o.status === 'In Transit' ? 'selected' : ''}>In Transit</option>
                  <option value="Customs / Port" ${o.status === 'Customs / Port' ? 'selected' : ''}>Customs / Port</option>
                  <option value="Delivered" ${o.status === 'Delivered' ? 'selected' : ''}>Delivered</option>
                </select>
              </td>
              <td class="py-2 px-1 text-xs work-wrap">
                ${Object.entries(attention(o,today)).filter(([,yes]) => yes).map(([key]) => '<span class="work-pill">' + attentionLabels[key] + '</span>').join('')}
                ${o.followUpOwner ? '<div class="font-semibold">' + escapeHTML(o.followUpOwner) + '</div>' : ''}
                ${o.nextAction ? '<div>' + escapeHTML(o.nextAction) + '</div>' : ''}
              </td>
              <td class="py-2 px-1 text-right whitespace-nowrap">
                <button type="button" data-action="edit" data-id="${escapeHTML(o.id)}" class="text-[11px] text-blue-600 hover:text-blue-800 font-medium mr-1.5">Edit</button>
                <button type="button" data-action="delete" data-id="${escapeHTML(o.id)}" class="text-[11px] text-rose-600 hover:text-rose-800 font-medium">Del</button>
              </td>
            </tr>
          `;
        }).join('');
        controls();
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
        modalRevision = revision;
        document.getElementById('modal-title').textContent = item ? `Edit ${item.ypo}` : 'Add Yarn Order';
        document.getElementById('f-id').value = item ? item.id : '';
        document.getElementById('f-ypo').value = item ? item.ypo : '';
        document.getElementById('f-focus').value = item ? item.focus : '';
        populateSupplierDropdowns(item ? item.supplier : null);
        document.getElementById('f-origin').value = item ? (item.origin || SUPPLIER_ORIGIN[item.supplier] || 'CN') : (SUPPLIER_ORIGIN[document.getElementById('f-supplier').value] || 'CN');
        byId('f-ready-date').value = item?.readyDate || '';
        document.getElementById('f-payment').value = item ? item.payment : 'L/C 60 Days';
        document.getElementById('f-mode').value = item ? item.mode : 'SEA';
        populateModalCarrier(item ? item.mode : 'SEA', item ? item.carrier : 'MSC');
        document.getElementById('f-etd').value = item ? item.etd : new Date().toISOString().slice(0, 10);
        document.getElementById('f-eta').value = item ? item.eta : new Date().toISOString().slice(0, 10);
        document.getElementById('f-inhouse').value = item ? (item.inHouse || '') : '';
        document.getElementById('f-exemption').value = item ? (item.exemption || 'No Delay') : 'No Delay';
        document.getElementById('f-status').value = item ? item.status : 'In Transit';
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
          'Origin': o.origin || SUPPLIER_ORIGIN[o.supplier] || 'CN',
          'Mode': o.mode,
          'ETD': o.etd || '',
          'ETA': o.eta || '',
          'In House': o.inHouse || '',
          'Exemptions': o.exemption || 'No Delay',
          'Liner / Airline / Courier': o.carrier,
          'Buyer Name': o.buyer || '',
          'Invoice Value (USD)': Number(o.usd || 0),
          'Payment Status': o.paid,
          'Shipment Status': o.status,
          ...(teamAdditions ? {'Follow-up Owner': o.followUpOwner || '', 'Next Action': o.nextAction || ''} : {})
        }));
        if (typeof XLSX !== 'undefined') {
          const wb = XLSX.utils.book_new();
          XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Yarn_Imports');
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
        const expected = revision;

        try {window.YDT_SAFETY.spreadsheet(file);}
        catch(error) {showToast(error.message);e.target.value='';return;}
        const reader = new FileReader();
        reader.onerror = () => {showToast('Could not read the spreadsheet.');e.target.value='';};
        reader.onload = async (evt) => {
          if (!mayEdit()) return;
          try {
            const {wb,rows} = window.YDT_SAFETY.readSheet(XLSX,evt.target.result,file);
            const date1904 = Boolean(wb.Workbook?.WBProps?.date1904);
            if (wb.Sheets['Split Shipments'] || rows.some(row=>row['Ordered (kg)'] != null && row['Ordered (kg)'] !== '')) {
              throw Error('This report includes split shipments. Use the shared tracker and a full JSON backup.');
            }
            if (!rows.length) { showToast('No rows found'); return; }
            const imported = rows.map((r, i) => ({
              id: crypto.randomUUID(),
              ypo: String(r['YPO Ref'] || r['YPO'] || r['PO'] || '').trim(),
              focus: String(r['FOCUS Ref'] || r['FOCUS'] || '').trim(),
              supplier: String(r['Supplier'] || '').trim(),
              readyDate: importDate(r['Ready Date'], date1904),
              origin: String(r['Origin'] || 'CN').trim().toUpperCase(),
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
              status: String(r['Shipment Status'] || 'In Transit').trim(),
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
        if (!mayEdit() || revision !== 0 || orders.length) return;
        let previous;
        try {
          const raw = localStorage.getItem('flexknit_simple_orders_v9');
          const oldOrders = raw ? JSON.parse(raw) : [];
          previous = readBackup(JSON.stringify({format:'fleximp-orders',version:1,orders:oldOrders}));
        } catch {
          showToast('The old browser data could not be read. Nothing was changed.');
          return;
        }
        if (!previous.length) {
          showToast('No saved orders found in this browser. Nothing was changed.');
          return;
        }
        if (!window.confirm('Copy ' + previous.length + ' previous order(s) into this local tracker? The original tracker stays unchanged. The copy may include sample data.')) return;
        if (await replaceOrders(previous, 0)) showToast('Previous browser orders imported');
      });

      backupInput.addEventListener('change', async () => {
        const file = backupInput.files?.[0];
        backupInput.value = '';
        if (!file || !mayEdit()) return;
        const expected = revision;

        let restored;
        try {
          window.YDT_SAFETY.backup(file);
          restored = readBackup(await file.text());
          if (restored.length > 5000) throw Error('Too many backup rows');
        } catch (error) {
          showToast(error instanceof Error && /Unsaved copies|split shipments/.test(error.message) ? error.message : 'This is not a valid backup. No orders were changed.');
          return;
        }
        if (!mayEdit()) return;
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
        if (!button) return;
        const order = orders.find(x => x.id === button.dataset.id);
        if (!order) return;
        if (!mayEdit()) return;
        if (button.dataset.action === 'edit') openModal(order);
        if (button.dataset.action === 'delete' &&
            window.confirm('Delete order ' + order.ypo + ' from this browser?')) {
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
          if (SUPPLIER_ORIGIN[e.target.value]) {
            document.getElementById('f-origin').value = SUPPLIER_ORIGIN[e.target.value];
          }
        }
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
        if (await replaceOrders(orders.map(x=>x.id === order.id ? order : x))) showToast('Order saved in this browser');
        else { renderTable(); controls(); }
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
          origin: document.getElementById('f-origin').value,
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
        const nextOrders = id ? orders.map(x => x.id === id ? rec : x) : [rec, ...orders];
        if (!await replaceOrders(nextOrders, modalRevision)) return;
        closeModal();
        showToast(id ? `Updated ${rec.ypo}` : `Added ${rec.ypo}`);
      });

      renderAll();
      byId('refresh-orders').addEventListener('click', reloadLocal);
      byId('save-recovery').addEventListener('click', () => {
        if (unsavedOrders) downloadBackup(unsavedOrders, 'unsaved-copy');
      });
      window.addEventListener('storage', event => {
        if (event.key !== STORAGE_KEY && event.key !== null) return;
        if (byId('order-modal').classList.contains('hidden') &&
            !byId('orders-tbody').contains(document.activeElement)) reloadLocal();
        else syncStatus('Orders changed in another tab. Refresh after finishing this edit.');
      });
      reloadLocal();
    })();
