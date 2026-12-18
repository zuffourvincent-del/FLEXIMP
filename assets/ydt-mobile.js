(() => {
  'use strict';
  const table = document.querySelector('.ydt-orders table');
  if (!table) return;
  const tbody = table.querySelector('#orders-tbody');
  const media = matchMedia('(max-width: 820px), (max-width: 1024px) and (max-height: 650px) and (pointer: coarse)');
  const labels = [...table.querySelectorAll('thead th')].map(th => th.textContent.trim());
  const expanded = new Set();
  const primary = new Set([0,2,8,12,14]);
  const wide = new Set([0,2,4,10,13,14]);
  function setOpen(row, button, open) {
    row.classList.toggle('ydt-mobile-open', open);
    button.setAttribute('aria-expanded', String(open));
    button.textContent = open ? 'Hide details' : 'Order details';
    button.setAttribute('aria-label', button.textContent + ' for ' + button.dataset.ypo);
  }
  function refresh() {
    if (!media.matches) return;
    for (const row of tbody.rows) {
      if (row.classList.contains('ydt-mobile-card') || row.cells.length !== labels.length) continue;
      const key = row.querySelector('button[data-id]')?.dataset.id;
      if (!key) continue;
      const ypo = row.cells[0].textContent.trim();
      row.setAttribute('role','row');
      for (let i=0;i<row.cells.length;i++) {
        const cell = row.cells[i];
        cell.setAttribute('role','cell');
        if (!primary.has(i)) cell.classList.add('ydt-mobile-secondary');
        if (wide.has(i)) cell.classList.add('ydt-mobile-wide');
        if (i===10) cell.classList.add('ydt-mobile-delay');
        if (i===14) cell.classList.add('ydt-mobile-actions');
        if (i!==0 && i!==14) {
          const tag = document.createElement('span');
          tag.className = 'ydt-mobile-label';
          tag.textContent = labels[i];
          cell.prepend(tag);
        }
        for (const field of cell.querySelectorAll('select,input:not([type=hidden])')) {
          if (!field.hasAttribute('aria-label')) {
            field.setAttribute('aria-label', (field.dataset.action === 'delay-days' ? 'Delay days' : labels[i]) + ' for ' + ypo);
          }
        }
      }
      const button = document.createElement('button'), title = document.createElement('span');
      title.textContent = ypo;
      button.type = 'button';
      button.className = 'ydt-mobile-toggle';
      button.dataset.ypo = ypo;
      button.addEventListener('click', () => {
        const open = !expanded.has(key);
        if (open) expanded.add(key); else expanded.delete(key);
        setOpen(row,button,open);
      });
      if (expanded.size > 500) expanded.clear();
      setOpen(row,button,expanded.has(key));
      row.cells[0].replaceChildren(title,button);
      row.classList.add('ydt-mobile-card');
    }
  }
  const observer = new MutationObserver(refresh);
  observer.observe(tbody,{childList:true});
  media.addEventListener('change',refresh);
  refresh();
})();
