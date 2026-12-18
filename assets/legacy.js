    (function () {
      const STORAGE_KEY = 'flexknit_simple_orders_v9';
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
      const SUPPLIER_ORIGIN = {
        'Zhejiang Xinhe Spinning': 'CN',
        'Shandong Lutai Textile': 'CN',
        'Filatura di Biella S.p.A.': 'IT',
        'Vardhman Textiles Ltd': 'IN',
        'Floreal Yarn Ltd': 'MU',
        'Laxtons Yarns Ltd': 'UK'
      };
      const CARRIERS_BY_MODE = {
        SEA: ['MSC', 'MSK', 'CMA', 'PIL', 'UAFL'],
        AIR: ['AF', 'MK', 'TK', 'EK', 'ET', 'SS', 'UU', 'KE', '4Z'],
        COU: ['DHL', 'FedEx', 'UPS', 'TNT']
      };
      const DEFAULT_ORDERS = [
        { id: 'o-1', ypo: 'YPO-2026-841', focus: '', supplier: 'Zhejiang Xinhe Spinning', origin: 'CN', payment: 'L/C 60 Days', mode: 'SEA', etd: '2026-11-18', eta: '2026-12-26', inHouse: '2026-12-30', exemption: 'No Delay', carrier: 'MSK', buyer: 'Bestseller', usd: 59200, status: 'In Transit', paid: 'Pending' },
        { id: 'o-2', ypo: 'YPO-2026-849', focus: '', supplier: 'Filatura di Biella S.p.A.', origin: 'IT', payment: 'TT 30% Adv / 70% BL', mode: 'AIR', etd: '2026-12-07', baseEta: '2026-12-11', eta: '2026-12-16', inHouse: '2026-12-18', exemption: 'Port / Customs Congestion', delayDays: 5, carrier: 'AF', buyer: 'Marks & Spencer', usd: 38400, status: 'Customs / Port', paid: 'Pending' },
        { id: 'o-3', ypo: 'YPO-2026-852', focus: '', supplier: 'Vardhman Textiles Ltd', origin: 'IN', payment: 'DP at Sight', mode: 'SEA', etd: '2026-11-25', baseEta: '2026-12-30', eta: '2027-01-06', inHouse: '2027-01-10', exemption: 'Vessel Delay', delayDays: 7, carrier: 'PIL', buyer: 'Next', usd: 46860, status: 'In Transit', paid: 'Pending' },
        { id: 'o-4', ypo: 'YPO-2026-855', focus: '', supplier: 'Floreal Yarn Ltd', origin: 'MU', payment: 'L/C at Sight', mode: 'SEA', etd: '2026-12-09', eta: '2026-12-12', inHouse: '2026-12-14', exemption: 'No Delay', carrier: 'UAFL', buyer: 'C&A', usd: 34220, status: 'Customs / Port', paid: 'Pending' },
        { id: 'o-5', ypo: 'YPO-2026-861', focus: '', supplier: 'Laxtons Yarns Ltd', origin: 'UK', payment: 'Net 45 Days', mode: 'SEA', etd: '2026-11-12', baseEta: '2026-12-22', eta: '2026-12-27', inHouse: '2026-12-31', exemption: 'Missing / Late Docs', delayDays: 5, carrier: 'MSC', buyer: 'Zara', usd: 26850, status: 'In Transit', paid: 'Pending' },
        { id: 'o-6', ypo: 'YPO-2026-830', focus: '', supplier: 'Shandong Lutai Textile', origin: 'CN', payment: 'L/C 60 Days', mode: 'SEA', etd: '2026-10-28', eta: '2026-12-05', inHouse: '2026-12-08', exemption: 'No Delay', carrier: 'CMA', buyer: 'H&M', usd: 54400, status: 'Delivered', paid: 'Paid' }
      ];

      let orders = [], saveBlocked = false;
      function escapeHTML(value) {
        return String(value ?? '').replace(/[&<>"']/g, ch => ({
          '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[ch]);
      }

      function loadOrders() {
        try {
          const raw = localStorage.getItem(STORAGE_KEY);
          if (raw === null) {
            orders = structuredClone(DEFAULT_ORDERS);
            return;
          }
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.every(o => o && typeof o === 'object' && typeof o.id === 'string')) {
            orders = parsed;
            return;
          }
        } catch {}
        saveBlocked = true;
        orders = [];
        document.getElementById('legacy-storage-warning').hidden = false;
      }

      function saveOrders() {
        if (saveBlocked) { showToast('Saved data could not be read. Nothing was overwritten.'); return false; }
        try {localStorage.setItem(STORAGE_KEY, JSON.stringify(orders));return true;}
        catch {showToast('Could not save in this browser. Nothing was overwritten.');return false;}
      }
      function legacyBackup() {
        if (saveBlocked) {showToast('Browser storage could not be read.');return;}
        const url=URL.createObjectURL(new Blob([JSON.stringify({
          format:'fleximp-orders',version:1,exportedAt:new Date().toISOString(),orders
        },null,2)],{type:'application/json'}));
        const link=document.createElement('a');
        link.href=url;
        link.download='YDT-legacy-backup-'+new Date().toISOString().slice(0,10)+'.json';
        link.click();
        setTimeout(()=>URL.revokeObjectURL(url),1000);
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
        const rule = Object.hasOwn(EXEMPTION_RULES,ex) ? EXEMPTION_RULES[ex] : EXEMPTION_RULES['No Delay'];
        const days = typeof o.delayDays === 'number' ? o.delayDays : rule.defaultDays;
        if (ex === 'No Delay') return '';
        if (rule.type === 'fixed') {
          return `<span class="text-[10px] font-semibold text-rose-700 bg-rose-50 px-1.5 py-0.5 rounded">+${escapeHTML(days)}d</span>`;
        }
        if (rule.type === 'select') {
          return `<select data-action="delay-days" data-id="${escapeHTML(o.id)}" class="text-[10px] font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded px-1 py-0.5 focus:outline-none">
            ${rule.options.map(d => `<option value="${d}" ${Number(days) === d ? 'selected' : ''}>+${d}d</option>`).join('')}
          </select>`;
        }
        return `<input type="number" min="0" max="90" data-action="delay-days" data-id="${escapeHTML(o.id)}" value="${escapeHTML(days)}" title="Custom delay days" class="w-[44px] text-[10px] font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded px-1 py-0.5 focus:outline-none" />`;
      }

      function getCarrierOptions(mode, current) {
        const list = Object.hasOwn(CARRIERS_BY_MODE,mode) ? CARRIERS_BY_MODE[mode] : CARRIERS_BY_MODE.SEA;
        const opts = current && !list.includes(current) ? [current, ...list] : list;
        return opts.map(c => `<option value="${escapeHTML(c)}" ${c === current ? 'selected' : ''}>${escapeHTML(c)}</option>`).join('');
      }

      function populateModalCarrier(mode, selectedCarrier) {
        const el = document.getElementById('f-carrier');
        const list = Object.hasOwn(CARRIERS_BY_MODE,mode) ? CARRIERS_BY_MODE[mode] : CARRIERS_BY_MODE.SEA;
        el.innerHTML = getCarrierOptions(mode, selectedCarrier && list.includes(selectedCarrier) ? selectedCarrier : list[0]);
      }

      function getSuppliersList() {
        const base = ['Zhejiang Xinhe Spinning', 'Filatura di Biella S.p.A.', 'Vardhman Textiles Ltd', 'Floreal Yarn Ltd', 'Laxtons Yarns Ltd', 'Shandong Lutai Textile'];
        const fromOrders = orders.map(o => o.supplier).filter(Boolean);
        return [...new Set([...base, ...fromOrders])].sort();
      }

      function populateSupplierDropdowns(selectedValue) {
        const list = getSuppliersList();
        const filterEl = document.getElementById('filter-supplier');
        const prevFilter = filterEl.value;
        filterEl.innerHTML = '<option value="ALL">All Suppliers</option>' + list.map(s => `<option value="${escapeHTML(s)}">${escapeHTML(s)}</option>`).join('');
        if (prevFilter && (prevFilter === 'ALL' || list.includes(prevFilter))) filterEl.value = prevFilter;

        const modalEl = document.getElementById('f-supplier');
        modalEl.innerHTML = list.map(s => `<option value="${escapeHTML(s)}">${escapeHTML(s)}</option>`).join('') + '<option value="__NEW__">+ Add New Supplier...</option>';
        if (selectedValue && list.includes(selectedValue)) {
          modalEl.value = selectedValue;
        } else if (list.length) {
          modalEl.value = list[0];
        }
        document.getElementById('f-supplier-new').classList.add('hidden');
        document.getElementById('f-supplier-new').value = '';
      }

      function getFiltered() {
        const q = (document.getElementById('filter-search').value || '').toLowerCase().trim();
        const sup = document.getElementById('filter-supplier').value;
        const mode = document.getElementById('filter-mode').value;
        const pay = document.getElementById('filter-pay').value;
        return orders.filter(o => {
          if (sup !== 'ALL' && o.supplier !== sup) return false;
          if (mode !== 'ALL' && o.mode !== mode) return false;
          const ex = document.getElementById('filter-exemption').value;
          if (ex !== 'ALL' && (o.exemption || 'No Delay') !== ex) return false;
          if (pay !== 'ALL' && o.paid !== pay) return false;
          if (q) {
            const hay = `${escapeHTML(o.ypo)} ${o.focus} ${escapeHTML(o.supplier)} ${o.payment} ${o.carrier} ${o.buyer || ''}`.toLowerCase();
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
        const rows = getFiltered();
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
                <div class="text-[11px] font-medium text-slate-800">${escapeHTML(o.buyer || '—')}</div>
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
                <div title="${escapeHTML((o.exemption && o.exemption !== 'No Delay') ? 'Delayed +' + (o.delayDays || 0) + 'd (' + o.exemption + ')' : 'On Schedule')}" class="relative inline-flex items-center justify-between gap-1 px-1.5 py-1 rounded border ${(o.exemption && o.exemption !== 'No Delay') ? 'border-rose-400 bg-rose-50 text-rose-700' : 'border-slate-200 bg-white text-slate-800'} text-[11px] font-semibold w-[76px] hover:border-blue-400">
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
              <td class="py-2 px-1 text-right whitespace-nowrap">
                <button type="button" data-action="edit" data-id="${escapeHTML(o.id)}" class="text-[11px] text-blue-600 hover:text-blue-800 font-medium mr-1.5">Edit</button>
                <button type="button" data-action="delete" data-id="${escapeHTML(o.id)}" class="text-[11px] text-rose-600 hover:text-rose-800 font-medium">Del</button>
              </td>
            </tr>
          `;
        }).join('');
      }

      function renderAll() {
        populateSupplierDropdowns();
        renderKPIs();
        renderTable();
        if (typeof lucide !== 'undefined') lucide.createIcons();
      }

      function openModal(item) {
        document.getElementById('modal-title').textContent = item ? `Edit ${item.ypo}` : 'Add Yarn Order';
        document.getElementById('f-id').value = item ? item.id : '';
        document.getElementById('f-ypo').value = item ? item.ypo : '';
        document.getElementById('f-focus').value = item ? item.focus : '';
        populateSupplierDropdowns(item ? item.supplier : null);
        document.getElementById('f-origin').value = item ? (item.origin || SUPPLIER_ORIGIN[item.supplier] || 'CN') : (SUPPLIER_ORIGIN[document.getElementById('f-supplier').value] || 'CN');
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
          'Origin': o.origin || SUPPLIER_ORIGIN[o.supplier] || 'CN',
          'Mode of Payment': o.payment,
          'Mode': o.mode,
          'ETD': formatDDMMYY(o.etd),
          'ETA': formatDDMMYY(o.eta),
          'In House': formatDDMMYY(o.inHouse),
          'Exemptions': o.exemption || 'No Delay',
          'Liner / Airline / Courier': o.carrier,
          'Buyer Name': o.buyer || '',
          'Invoice Value (USD)': Number(o.usd || 0),
          'Payment Status': o.paid,
          'Shipment Status': o.status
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
        document.getElementById('input-import-file').click();
      });

      document.getElementById('input-import-file').addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file || typeof XLSX === 'undefined') return;
        try {window.YDT_SAFETY.spreadsheet(file);}
        catch(error) {showToast(error.message);e.target.value='';return;}
        const reader = new FileReader();
        reader.onerror = () => {showToast('Could not read the spreadsheet.');e.target.value='';};
        reader.onload = (evt) => {
          try {
            const {wb,rows}=window.YDT_SAFETY.readSheet(XLSX,evt.target.result,file);
            if (wb.Sheets['Split Shipments'] || rows.some(row=>row['Ordered (kg)'] != null && row['Ordered (kg)'] !== ''))
              throw Error('This report includes split shipments. Use the shared tracker instead.');
            if (!rows.length) { showToast('No rows found'); return; }
            const imported = rows.map((r, i) => ({
              id: 'o-up-' + Date.now() + '-' + i,
              ypo: String(r['YPO Ref'] || r['YPO'] || r['PO'] || '').trim(),
              focus: String(r['FOCUS Ref'] || r['FOCUS'] || '').trim(),
              supplier: String(r['Supplier'] || '').trim(),
              origin: String(r['Origin'] || 'CN').trim().toUpperCase(),
              payment: String(r['Mode of Payment'] || r['Payment'] || 'L/C 60 Days').trim(),
              mode: String(r['Mode'] || 'SEA').trim().slice(0, 3).toUpperCase(),
              etd: String(r['ETD'] || '').slice(0, 10),
              eta: String(r['ETA'] || '').slice(0, 10),
              inHouse: String(r['In House'] || r['InHouse'] || '').slice(0, 10),
              exemption: String(r['Exemptions'] || r['Exemption'] || 'No Delay').trim(),
              carrier: String(r['Liner / Airline / Courier'] || r['Carrier'] || '').trim(),
              buyer: String(r['Buyer Name'] || r['Buyer'] || '').trim(),
              usd: Number(r['Invoice Value (USD)'] || r['USD'] || 0) || 0,
              paid: String(r['Payment Status'] || '').toLowerCase() === 'paid' ? 'Paid' : 'Pending',
              status: String(r['Shipment Status'] || 'In Transit').trim()
            }));
            if (!window.YDT_SAFETY.confirmImport(orders,imported)) return;
            orders = [...imported, ...orders];
            if (!saveOrders()) {loadOrders();renderAll();return;}
            renderAll();
            showToast(`Imported ${imported.length} order(s)`);
          } catch (err) {
            showToast(err instanceof Error ? 'Import not saved. ' + err.message.slice(0,180) : 'Could not read the file.');
          } finally {
            e.target.value = '';
          }
        };
        reader.readAsArrayBuffer(file);
      });

      document.getElementById('legacy-backup').addEventListener('click',legacyBackup);
      document.getElementById('btn-reset').addEventListener('click', () => {
        if (saveBlocked || !window.confirm('Replace all orders in this browser with sample data? YDT will download a backup first. This does not change the shared tracker.')) return;
        if (orders.length) legacyBackup();
        orders = JSON.parse(JSON.stringify(DEFAULT_ORDERS));
        if (!saveOrders()) {loadOrders();renderAll();return;}
        renderAll();
        showToast('Sample data restored');
      });

      ['filter-search', 'filter-supplier', 'filter-mode', 'filter-exemption', 'filter-pay'].forEach(id => {
        document.getElementById(id).addEventListener('input', renderTable);
        document.getElementById(id).addEventListener('change', renderTable);
      });

      document.getElementById('orders-tbody').addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-action]');
        if (!btn) return;
        const id = btn.dataset.id;
        if (btn.dataset.action === 'toggle-paid') {
          const o = orders.find(x => x.id === id);
          if (o) {
            o.paid = o.paid === 'Paid' ? 'Pending' : 'Paid';
            if (!saveOrders()) {loadOrders();renderAll();return;}
            renderAll();
            showToast(`${o.ypo} marked ${o.paid}`);
          }
        } else if (btn.dataset.action === 'edit') {
          const o = orders.find(x => x.id === id);
          if (o) openModal(o);
        } else if (btn.dataset.action === 'delete' &&
            window.confirm('Delete this order from this browser? The shared tracker is unaffected.')) {
          orders = orders.filter(x => x.id !== id);
          if (!saveOrders()) {loadOrders();renderAll();return;}
          renderAll();
          showToast('Order removed');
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

      document.getElementById('orders-tbody').addEventListener('change', (e) => {
        const sel = e.target.closest('select[data-action], input[data-action]');
        if (!sel) return;
        const o = orders.find(x => x.id === sel.dataset.id);
        if (!o) return;
        const act = sel.dataset.action;
        if (act === 'focus') {
          o.focus = sel.value.trim();
          if (!saveOrders()) {loadOrders();renderAll();return;}
          showToast(`${o.ypo} FOCUS -> ${o.focus || 'cleared'}`);
          return;
        } else if (act === 'etd') {
          o.etd = sel.value;
          if (!saveOrders()) {loadOrders();renderAll();return;}
          renderTable();
          if (typeof lucide !== 'undefined') lucide.createIcons();
          showToast(`${o.ypo} ETD -> ${formatDDMMYY(o.etd)}`);
          return;
        } else if (act === 'eta') {
          o.eta = sel.value;
          o.baseEta = (o.exemption && o.exemption !== 'No Delay') ? addDays(sel.value, -(Number(o.delayDays || 0))) : sel.value;
          if (!saveOrders()) {loadOrders();renderAll();return;}
          renderTable();
          if (typeof lucide !== 'undefined') lucide.createIcons();
          showToast(`${o.ypo} ETA -> ${formatDDMMYY(o.eta)}`);
          return;
        } else if (act === 'inhouse') {
          o.inHouse = sel.value;
          if (!saveOrders()) {loadOrders();renderAll();return;}
          renderTable();
          if (typeof lucide !== 'undefined') lucide.createIcons();
          showToast(`${o.ypo} In House -> ${formatDDMMYY(o.inHouse)}`);
          return;
        } else if (act === 'exemption') {
          const prevDays = Number(o.delayDays || 0);
          if (!o.baseEta) {
            o.baseEta = (o.exemption && o.exemption !== 'No Delay') ? addDays(o.eta, -prevDays) : o.eta;
          }
          o.exemption = sel.value;
          const rule = EXEMPTION_RULES[o.exemption] || EXEMPTION_RULES['No Delay'];
          o.delayDays = rule.defaultDays;
          o.eta = addDays(o.baseEta, o.delayDays);
          if (!saveOrders()) {loadOrders();renderAll();return;}
          renderTable();
          if (typeof lucide !== 'undefined') lucide.createIcons();
          showToast(o.delayDays > 0 ? `${o.ypo} +${o.delayDays}d -> ETA ${formatDDMMYY(o.eta)}` : `${o.ypo} ETA restored -> ${formatDDMMYY(o.eta)}`);
          return;
        } else if (act === 'delay-days') {
          const prevDays = Number(o.delayDays || 0);
          if (!o.baseEta) o.baseEta = addDays(o.eta, -prevDays);
          o.delayDays = Math.max(0, Number(sel.value) || 0);
          o.eta = addDays(o.baseEta, o.delayDays);
          if (!saveOrders()) {loadOrders();renderAll();return;}
          renderTable();
          if (typeof lucide !== 'undefined') lucide.createIcons();
          showToast(`${o.ypo} +${o.delayDays}d -> ETA ${formatDDMMYY(o.eta)}`);
          return;
        }
        if (act === 'status') {
          o.status = sel.value;
          if (!saveOrders()) {loadOrders();renderAll();return;}
          renderKPIs();
          showToast(`${o.ypo} -> ${o.status}`);
        } else if (act === 'payment-mode') {
          o.payment = sel.value;
          if (!saveOrders()) {loadOrders();renderAll();return;}
          showToast(`${o.ypo} payment -> ${o.payment}`);
        } else if (act === 'ship-mode') {
          o.mode = sel.value;
          const valid = CARRIERS_BY_MODE[o.mode] || [];
          if (!valid.includes(o.carrier)) o.carrier = valid[0] || '';
          if (!saveOrders()) {loadOrders();renderAll();return;}
          renderAll();
          showToast(`${o.ypo} mode -> ${o.mode} (${o.carrier})`);
        } else if (act === 'carrier') {
          o.carrier = sel.value;
          if (!saveOrders()) {loadOrders();renderAll();return;}
          showToast(`${o.ypo} carrier -> ${o.carrier}`);
        }
      });

      document.getElementById('order-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const id = document.getElementById('f-id').value;
        const rec = {
          id: id || 'o-' + Date.now(),
          ypo: document.getElementById('f-ypo').value.trim(),
          focus: document.getElementById('f-focus').value.trim(),
          supplier: document.getElementById('f-supplier').value === '__NEW__' ? document.getElementById('f-supplier-new').value.trim() : document.getElementById('f-supplier').value.trim(),
          origin: document.getElementById('f-origin').value,
          payment: document.getElementById('f-payment').value,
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
          paid: document.getElementById('f-paid').value
        };
        if (id) {
          orders = orders.map(x => x.id === id ? rec : x);
          showToast(`Updated ${rec.ypo}`);
        } else {
          orders.unshift(rec);
          showToast(`Added ${rec.ypo}`);
        }
        if (!saveOrders()) {loadOrders();renderAll();return;}
        closeModal();
        renderAll();
      });

      loadOrders();
      renderAll();
    })();