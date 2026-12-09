(() => {
  // ---------- anti-clickjacking ----------
  // If another website loads this app inside a frame, remove every control and only
  // offer a link to open the app on its own, so nobody can trick you into clicking its buttons.
  if (window.self !== window.top) {
    document.body.replaceChildren();
    const a = document.createElement('a');
    a.href = window.location.href; a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.textContent = 'Open Rider Ledger';
    a.style.cssText = 'display:block;margin:40px auto;text-align:center;font:600 16px system-ui;color:#00a650';
    document.body.append(a);
    document.getElementById('antiFrame').remove();
    return;
  }
  document.getElementById('antiFrame').remove();

  // Every time you publish a change, bump APP_VERSION here AND the same number in:
  // index.html (app.js?v=N) and sw.js (VERSION and app.js?v=N). The tests check they match.
  const APP_VERSION = { number: 4, date: '10 Dec 2026' };
  const BACKUP_REMIND_DAYS = 7;
  const KEY = 'riderLedger.v1';
  const TYPES = {
    income: { label: 'Income', icon: '💰', color: 'var(--income)' },
    fuel:   { label: 'Fuel', icon: '⛽', color: 'var(--fuel)' },
    food:   { label: 'Food & Drink', icon: '🍜', color: 'var(--food)' },
  };
  const $ = s => document.querySelector(s);
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  // ---------- storage ----------
  // Every piece of stored or restored data goes through here: anything that is
  // not the exact shape we expect is dropped, so a bad backup can't inject code or break the app.
  const cleanCurrency = c => (typeof c === 'string' ? c.replace(/[^\p{L}\p{Sc}.$ ]/gu, '').trim().slice(0, 5) : '') || 'RM';
  function cleanEntry(e) {
    if (!e || typeof e !== 'object') return null;
    if (!Object.prototype.hasOwnProperty.call(TYPES, e.type)) return null;
    if (typeof e.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(e.date)) return null;
    const amount = Number(e.amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1e7) return null;
    const orders = Math.floor(Number(e.orders));
    return {
      id: typeof e.id === 'string' && /^[a-z0-9]{1,40}$/.test(e.id) ? e.id : uid(),
      date: e.date,
      type: e.type,
      amount: Math.round(amount * 100) / 100,
      orders: e.type === 'income' && Number.isFinite(orders) && orders > 0 && orders < 10000 ? orders : 0,
      note: typeof e.note === 'string' ? e.note.slice(0, 200) : '',
      created: Number.isFinite(Number(e.created)) ? Number(e.created) : Date.now(),
    };
  }
  const cleanDB = d => ({
    currency: cleanCurrency(d && d.currency),
    entries: Array.isArray(d && d.entries) ? d.entries.map(cleanEntry).filter(Boolean) : [],
    lastBackup: d && Number.isFinite(Number(d.lastBackup)) && Number(d.lastBackup) > 0 ? Number(d.lastBackup) : 0,
  });

  let db = { currency: 'RM', entries: [], lastBackup: 0 };
  try { const raw = localStorage.getItem(KEY); if (raw) db = cleanDB(JSON.parse(raw)); } catch (e) {}
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { toast('Could not save!'); } };
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  // ---------- helpers ----------
  const pad = n => String(n).padStart(2, '0');
  const isoDay = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseDay = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const escapeHTML = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = n => `${escapeHTML(db.currency)} ${(Math.round(n * 100) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 1800); }

  function totals(entries) {
    const t = { income: 0, fuel: 0, food: 0, orders: 0 };
    for (const e of entries) { t[e.type] += e.amount; if (e.orders) t.orders += e.orders; }
    t.expense = t.fuel + t.food;
    t.net = t.income - t.expense;
    return t;
  }

  function statsHTML(t, extra = '') {
    return `
      <div class="stat income"><div class="k">💰 Income</div><div class="v">${money(t.income)}</div></div>
      <div class="stat fuel"><div class="k">⛽ Fuel</div><div class="v">${money(t.fuel)}</div></div>
      <div class="stat food"><div class="k">🍜 Food &amp; Drink</div><div class="v">${money(t.food)}</div></div>
      <div class="stat"><div class="k">Total expenses</div><div class="v">${money(t.expense)}</div></div>
      <div class="stat net wide"><div><div class="k">Net profit (take-home)</div>
        <div class="v ${t.net < 0 ? 'neg' : ''}">${money(t.net)}</div></div>
        <div style="text-align:right">${extra}</div></div>`;
  }

  // ---------- state ----------
  let curType = 'income';
  const dayInput = $('#day'), monthInput = $('#month');
  dayInput.value = isoDay(new Date());
  monthInput.value = dayInput.value.slice(0, 7);
  document.querySelectorAll('.cur').forEach(el => el.textContent = db.currency);
  $('#currency').value = db.currency;

  // ---------- daily ----------
  function renderDay() {
    const day = dayInput.value;
    const list = db.entries.filter(e => e.date === day).sort((a, b) => a.created - b.created);
    const t = totals(list);
    const extra = t.orders ? `<div class="k">Orders</div><div class="v" style="font-size:18px">${t.orders}</div>
      <div class="k">${money(t.income / t.orders)}/order</div>` : '';
    $('#dayStats').innerHTML = statsHTML(t, extra);
    $('#dayList').innerHTML = list.length ? list.map(e => `
      <li>
        <span class="dot" style="background:${TYPES[e.type].color}"></span>
        <div class="li-main"><div class="t">${TYPES[e.type].icon} ${TYPES[e.type].label}${e.orders ? ` · ${Number(e.orders)} orders` : ''}</div>
          ${e.note ? `<div class="n">${escapeHTML(e.note)}</div>` : ''}</div>
        <span class="amt" style="color:${TYPES[e.type].color}">${e.type === 'income' ? '+' : '−'}${money(e.amount)}</span>
        <button class="del" data-id="${escapeHTML(e.id)}" aria-label="Delete">✕</button>
      </li>`).join('') : '<li class="empty">No entries for this day yet.</li>';
    renderBackupStatus();
  }

  // ---------- backup reminder ----------
  const DAY_MS = 24 * 60 * 60 * 1000;
  function renderBackupStatus() {
    const days = db.lastBackup ? Math.floor((Date.now() - db.lastBackup) / DAY_MS) : null;
    $('#backupStatus').textContent = days === null ? 'Last backup: never'
      : `Last backup: ${days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`}`;
    // Remind when there is data and it has been a week since the last backup
    // (or a week since the first entry, if there has never been a backup).
    const firstEntry = db.entries.reduce((m, e) => Math.min(m, e.created), Infinity);
    const since = db.lastBackup || firstEntry;
    const due = db.entries.length > 0 && Number.isFinite(since) && Date.now() - since >= BACKUP_REMIND_DAYS * DAY_MS;
    $('#backupNag').hidden = !due;
    if (due) $('#backupNagText').textContent = days === null ? "You haven't backed up your records yet." : `Your last backup was ${days} days ago.`;
  }
  function backupNow() {
    download(`rider-ledger-backup-${isoDay(new Date())}.json`, JSON.stringify(db, null, 2), 'application/json');
    db.lastBackup = Date.now(); save(); renderBackupStatus();
    toast('Backup saved to Downloads');
  }
  $('#typePills').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    curType = b.dataset.t;
    document.querySelectorAll('#typePills button').forEach(x => x.classList.toggle('on', x === b));
    $('#ordersWrap').style.visibility = curType === 'income' ? 'visible' : 'hidden';
    $('#amount').focus();
  });

  function addEntry() {
    const amount = parseFloat($('#amount').value);
    if (!(amount > 0)) { toast('Enter an amount'); $('#amount').focus(); return; }
    const orders = curType === 'income' ? parseInt($('#orders').value, 10) || 0 : 0;
    const entry = cleanEntry({ id: uid(), date: dayInput.value, type: curType, amount, orders, note: $('#note').value.trim(), created: Date.now() });
    if (!entry) { toast('Check the amount and date'); return; }
    db.entries.push(entry);
    save();
    $('#amount').value = ''; $('#orders').value = ''; $('#note').value = '';
    toast(`${TYPES[curType].label} added`);
    renderDay();
  }
  $('#addBtn').addEventListener('click', addEntry);
  ['amount', 'orders', 'note'].forEach(id => $('#' + id).addEventListener('keydown', e => { if (e.key === 'Enter') addEntry(); }));

  $('#dayList').addEventListener('click', e => {
    const b = e.target.closest('.del'); if (!b) return;
    if (!confirm('Delete this entry?')) return;
    db.entries = db.entries.filter(x => x.id !== b.dataset.id); save(); renderDay();
  });

  const shiftDay = n => { const d = parseDay(dayInput.value); d.setDate(d.getDate() + n); dayInput.value = isoDay(d); renderDay(); };
  $('#prevDay').onclick = () => shiftDay(-1);
  $('#nextDay').onclick = () => shiftDay(1);
  dayInput.addEventListener('change', () => { if (!dayInput.value) dayInput.value = isoDay(new Date()); renderDay(); });

  // ---------- monthly ----------
  function renderMonth() {
    const m = monthInput.value;
    const list = db.entries.filter(e => e.date.startsWith(m));
    const t = totals(list);
    const [y, mo] = m.split('-').map(Number);
    const daysIn = new Date(y, mo, 0).getDate();
    const byDay = [];
    for (let d = 1; d <= daysIn; d++) {
      const key = `${m}-${pad(d)}`;
      const dl = list.filter(e => e.date === key);
      byDay.push({ key, d, n: dl.length, ...totals(dl) });
    }
    const worked = byDay.filter(x => x.n > 0);
    const extra = worked.length ? `<div class="k">Days worked</div><div class="v" style="font-size:18px">${worked.length}</div>
      <div class="k">avg ${money(t.net / worked.length)}/day</div>` : '';
    $('#monthStats').innerHTML = statsHTML(t, extra);

    const max = Math.max(1, ...byDay.map(x => Math.abs(x.net)));
    $('#bars').innerHTML = byDay.map(x => `<div class="${x.net < 0 ? 'neg' : ''}" title="${x.d}: ${money(x.net)}" style="height:${(Math.abs(x.net) / max) * 100}%"></div>`).join('');
    const best = worked.slice().sort((a, b) => b.net - a.net)[0];
    $('#barsCaption').textContent = best ? `Best day: ${best.d} ${new Date(y, mo - 1).toLocaleString(undefined, { month: 'short' })} — ${money(best.net)}` : 'No data this month yet.';

    $('#monthTable').innerHTML = `<tr><th>Day</th><th>Income</th><th>Fuel</th><th>F&amp;B</th><th>Net</th></tr>` +
      (worked.length ? worked.map(x => {
        const wd = parseDay(x.key).toLocaleDateString(undefined, { weekday: 'short' });
        return `<tr class="click" data-day="${x.key}"><td>${x.d} ${wd}</td><td>${x.income.toFixed(2)}</td><td>${x.fuel.toFixed(2)}</td><td>${x.food.toFixed(2)}</td><td class="${x.net < 0 ? 'neg' : ''}"><b>${x.net.toFixed(2)}</b></td></tr>`;
      }).join('') + `<tr><td><b>Total</b></td><td><b>${t.income.toFixed(2)}</b></td><td><b>${t.fuel.toFixed(2)}</b></td><td><b>${t.food.toFixed(2)}</b></td><td class="${t.net < 0 ? 'neg' : ''}"><b>${t.net.toFixed(2)}</b></td></tr>`
      : `<tr><td colspan="5" class="empty" style="text-align:center">No entries this month.</td></tr>`);
  }
  $('#monthTable').addEventListener('click', e => {
    const tr = e.target.closest('tr[data-day]'); if (!tr) return;
    dayInput.value = tr.dataset.day; showView('v-day');
  });
  const shiftMonth = n => { const [y, m] = monthInput.value.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); monthInput.value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; renderMonth(); };
  $('#prevMonth').onclick = () => shiftMonth(-1);
  $('#nextMonth').onclick = () => shiftMonth(1);
  monthInput.addEventListener('change', () => { if (!monthInput.value) monthInput.value = isoDay(new Date()).slice(0, 7); renderMonth(); });

  // ---------- tabs ----------
  function showView(id) {
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('on', v.id === id));
    document.querySelectorAll('nav.tabs button').forEach(b => b.classList.toggle('on', b.dataset.v === id));
    if (id === 'v-day') renderDay();
    if (id === 'v-month') renderMonth();
    window.scrollTo(0, 0);
  }
  document.querySelector('nav.tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) showView(b.dataset.v); });

  // ---------- settings ----------
  $('#currency').addEventListener('change', e => {
    db.currency = cleanCurrency(e.target.value); save();
    e.target.value = db.currency;
    document.querySelectorAll('.cur').forEach(el => el.textContent = db.currency); toast('Currency saved');
  });
  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  $('#exportJson').onclick = backupNow;
  $('#backupNagBtn').onclick = backupNow;
  $('#exportCsv').onclick = () => {
    const rows = [['Date', 'Type', 'Amount', 'Orders', 'Note']];
    db.entries.slice().sort((a, b) => a.date.localeCompare(b.date) || a.created - b.created)
      .forEach(e => rows.push([e.date, TYPES[e.type].label, e.amount.toFixed(2), e.orders || '', e.note || '']));
    // A leading ' stops Excel from treating text that starts with = + - @ as a formula.
    const cell = c => { let s = String(c); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
    download(`rider-ledger-${isoDay(new Date())}.csv`, rows.map(r => r.map(cell).join(',')).join('\n'), 'text/csv');
  };
  $('#importBtn').onclick = () => $('#importFile').click();
  $('#importFile').addEventListener('change', async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    if (f.size > 5 * 1024 * 1024) { toast('Backup file is too large'); return; }
    let data;
    try { data = JSON.parse(await f.text()); } catch { toast('Not a valid backup file'); return; }
    if (!data || !Array.isArray(data.entries)) { toast('Not a valid backup file'); return; }
    const clean = cleanDB(data);
    const skipped = data.entries.length - clean.entries.length;
    if (!confirm(`Restore ${clean.entries.length} entries?${skipped ? ` (${skipped} invalid entries will be skipped.)` : ''} This replaces the data on this device.`)) return;
    db = clean; db.lastBackup = Date.now(); save();
    $('#currency').value = db.currency; toast('Backup restored'); renderDay();
  });
  $('#wipe').onclick = () => {
    if (!confirm('Delete ALL entries permanently? Export a backup first if unsure.')) return;
    db.entries = []; save(); toast('All data deleted'); renderDay();
  };

  // ---------- PWA ----------
  let deferred;
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; $('#installBtn').hidden = false; });
  $('#installBtn').onclick = async () => { if (!deferred) return; deferred.prompt(); await deferred.userChoice; deferred = null; $('#installBtn').hidden = true; };
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});

  $('#appVersion').textContent = `Rider Ledger · Version ${APP_VERSION.number} · ${APP_VERSION.date}`;

  renderDay();
})();
