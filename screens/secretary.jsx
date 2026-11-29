// secretary.jsx — "what's out of date?" One to-do list built from live data.
// Every item links straight to the record that needs attention. Items can be
// snoozed for a week ("Not now"); a snoozed item comes back on its own.

// How long a property can sit in a stage before the Secretary asks about it.
const SECRETARY_STAGE_LIMITS = { A: 30, B: 30, C: 90, D: 30, E: 14, F: 45, G: 45, H: 180 };
const SECRETARY_BANK_DAYS = 14;   // flag when no bank activity imported for this long
const SECRETARY_SNOOZE_DAYS = 7;

const SECRETARY_GROUPS = [
  { key: 'deadlines', label: 'Deadlines' },
  { key: 'deals',     label: 'Deals & properties' },
  { key: 'rentals',   label: 'Rentals' },
  { key: 'money',     label: 'Money & books' },
  { key: 'checks',    label: 'Data checks' },
  { key: 'sync',      label: 'Saving & sync' },
];

// Build every to-do item. Each: { key, group, level:'high'|'med'|'low', text, sub, route, action, issue? }
function buildSecretaryItems() {
  const s = Store.state;
  const today = TODAY();
  const out = [];
  const add = it => out.push(it);
  const props = s.properties || [];

  // ── Deadlines ──
  (s.exchanges || []).forEach(e => {
    if (e.status !== 'active' || !e.relinquishedSoldDate) return;
    [[45, '45-day 1031 identification deadline'], [180, '180-day 1031 closing deadline']].forEach(([n, label]) => {
      const due = addDaysISO(e.relinquishedSoldDate, n);
      const days = daysBetween(today, due);
      if (days < 0 || days > 30) return;
      add({ key: 'x' + n + ':' + e.id + ':' + due, group: 'deadlines', level: days <= 7 ? 'high' : 'med',
        text: label + (days === 0 ? ' is today' : ' in ' + days + ' day' + (days === 1 ? '' : 's')),
        sub: (e.relinquishedAddress || 'Exchange') + ' · due ' + fmtDate(due), route: '/exch1031', action: 'Open 1031' });
    });
  });
  (s.reminders || []).forEach(r => {
    if (r.done || !r.dueDate || r.dueDate >= today) return;
    const p = getProperty(r.propertyId);
    const late = daysBetween(r.dueDate, today);
    add({ key: 'rem:' + r.id, group: 'deadlines', level: late > 7 ? 'high' : 'med',
      text: (r.title || r.text || 'Task') + ' is overdue',
      sub: (p ? p.address + ' · ' : '') + 'was due ' + fmtDate(r.dueDate) + ' (' + late + ' day' + (late === 1 ? '' : 's') + ' ago)',
      route: p ? '/property/' + p.id : '/calendar', action: 'Open' });
  });

  // ── Deals & properties ──
  props.forEach(p => {
    const code = p.statusCode;
    const limit = SECRETARY_STAGE_LIMITS[code];
    const d = daysInCurrentStage(p);
    if (limit && d != null && d > limit) {
      add({ key: 'stuck:' + p.id + ':' + code, group: 'deals', level: d > limit * 2 ? 'high' : 'med',
        text: (p.address || 'Property') + ' has been in "' + (STATUS_LABEL[code] || code) + '" for ' + d + ' days',
        sub: 'Still right? Update the status if it has moved on.', route: '/property/' + p.id, action: 'Open' });
    }
    const ty = String(p.type || '').toLowerCase();
    if ((code === 'J' || code === 'I') && (ty === 'rental' || ty === '1031' || ty === '1031 replacement')) {
      add({ key: 'type:' + p.id + ':' + code, group: 'deals', level: 'med',
        text: (p.address || 'Property') + ' is ' + (code === 'J' ? 'Failed' : 'Sold') + ' but its type is still "' + p.type + '"',
        sub: 'Change the type so it stops counting as a rental.', route: '/property/' + p.id, action: 'Open' });
    }
  });
  (typeof offersAwaitingResponse === 'function' ? offersAwaitingResponse() : []).forEach(x => {
    if (x.days < 2) return;
    add({ key: 'offer:' + x.offer.id, group: 'deals', level: x.days > 5 ? 'high' : 'med',
      text: 'Offer on ' + x.property.address + ' has waited ' + x.days + ' days for a reply',
      sub: (x.offer.buyer || x.offer.buyerName || 'Buyer') + (x.offer.offerPrice ? ' · ' + fmtMoney(x.offer.offerPrice) : ''),
      route: '/property/' + x.property.id, action: 'Open' });
  });

  // ── Rentals ──
  getLedgerForMonth(getCurrentMonth()).forEach(r => {
    if (r.status !== 'late' && r.status !== 'partial') return;
    const t = getTenant(r.tenantId); const p = t && getProperty(t.propertyId);
    add({ key: 'rent:' + r.id + ':' + r.status, group: 'rentals', level: r.status === 'late' ? 'high' : 'med',
      text: (t ? t.name : 'Tenant') + ' — rent ' + (r.status === 'late' ? 'is late' : 'is only partly paid'),
      sub: (p ? p.address + ' · ' : '') + fmtMoney(r.paid || 0) + ' of ' + fmtMoney(r.charge || 0) + ' paid',
      route: '/rent', action: 'Open rent roll' });
  });
  getLeaseRenewalCandidates().forEach(({ tenant: t, days }) => {
    if (days > 60) return;
    const p = getProperty(t.propertyId);
    add({ key: 'lease:' + t.id + ':' + t.leaseEnd, group: 'rentals', level: days <= 30 ? 'high' : 'med',
      text: t.name + "'s lease " + (days < 0 ? 'ended ' + (-days) + ' days ago' : 'ends in ' + days + ' days'),
      sub: (p ? p.address + ' · ' : '') + 'renew or plan the move-out', route: p ? '/property/' + p.id + '/tenants' : '/rent', action: 'Open' });
  });

  // ── Money & books ──
  const untagged = untaggedTransactions();
  if (untagged.length) add({ key: 'untagged:' + untagged.length, group: 'money', level: untagged.length > 25 ? 'high' : 'med',
    text: untagged.length + ' transaction' + (untagged.length === 1 ? ' needs' : 's need') + ' a property or category',
    sub: 'Untagged rows are left out of the P&L and reports.', route: '/transactions', action: 'Tag them' });
  const lastTx = (s.transactions || []).reduce((a, t) => (t.date && t.date > a ? t.date : a), '');
  if (lastTx) {
    const gap = daysBetween(lastTx, today);
    if (gap > SECRETARY_BANK_DAYS) add({ key: 'bank:' + lastTx, group: 'money', level: gap > 30 ? 'high' : 'med',
      text: 'No bank activity imported in ' + gap + ' days', sub: 'Newest transaction is from ' + fmtDate(lastTx) + '. Import the latest statements.',
      route: '/bank-import', action: 'Bank import' });
  }

  // ── Data checks (the dashboard's existing integrity checks) ──
  (typeof getActiveIntegrityChecks === 'function' ? getActiveIntegrityChecks() : []).forEach(issue => {
    add({ key: 'chk:' + issue.sig, group: 'checks', level: issue.severity, text: issue.title,
      sub: (issue.items || []).slice(0, 3).join(' · ') + ((issue.items || []).length > 3 ? ' …' : ''),
      route: issue.route, action: issue.action || 'Review', issue });
  });

  // ── Saving & sync ──
  const health = (window.SyncHealth && SyncHealth.lastResult && SyncHealth.lastResult()) || [];
  health.forEach(f => add({ key: 'sync:' + f.id + ':' + f.title, group: 'sync', level: f.level === 'bad' ? 'high' : 'med',
    text: f.title, sub: f.detail, route: '/integration', action: 'Open sync' }));

  return out;
}

function secretarySnoozed() {
  const sn = (Store.state.uiState && Store.state.uiState.secretarySnooze) || {};
  const today = TODAY();
  return k => sn[k] && sn[k] > today;
}
function getActiveSecretaryItems() {
  const isSnoozed = secretarySnoozed();
  return buildSecretaryItems().filter(i => !isSnoozed(i.key));
}
function snoozeSecretaryItem(key, days = SECRETARY_SNOOZE_DAYS) {
  Store.update(s => {
    if (!s.uiState) s.uiState = {};
    const sn = s.uiState.secretarySnooze || {};
    const today = s.today || TODAY();
    // Drop expired entries so this never grows forever.
    Object.keys(sn).forEach(k => { if (!(sn[k] > today)) delete sn[k]; });
    sn[key] = addDaysISO(today, days);
    s.uiState.secretarySnooze = sn;
  });
}
function clearSecretarySnoozes() {
  Store.update(s => { if (s.uiState) s.uiState.secretarySnooze = {}; });
}

function secretarySummaryText(items) {
  const lines = ['Atmore Operations — ' + items.length + ' thing' + (items.length === 1 ? '' : 's') + ' need attention (' + fmtDate(TODAY()) + ')', ''];
  SECRETARY_GROUPS.forEach(g => {
    const gi = items.filter(i => i.group === g.key);
    if (!gi.length) return;
    lines.push(g.label + ':');
    gi.forEach(i => lines.push('  - ' + i.text + (i.sub ? ' (' + i.sub + ')' : '')));
    lines.push('');
  });
  return lines.join('\n');
}

const SECRETARY_LEVEL = {
  high: { tone: 'brick', label: 'Urgent' },
  med:  { tone: 'ochre', label: 'Soon' },
  low:  { tone: 'ghost', label: 'FYI' },
};

function SecretaryScreen() {
  const store = useStore();
  const [copied, setCopied] = useState(false);
  // Recomputed every render: useStore() hands back the same (mutated) state object,
  // so memoizing on it would show a stale list after an edit.
  const all = buildSecretaryItems();
  const isSnoozed = secretarySnoozed();
  const items = all.filter(i => !isSnoozed(i.key));
  const snoozedCount = all.length - items.length;
  const rank = { high: 0, med: 1, low: 2 };
  const urgent = items.filter(i => i.level === 'high').length;

  function open(i) {
    if (i.issue && typeof focusIssue === 'function') focusIssue(i.issue);
    else nav(i.route);
  }
  function copy() {
    const text = secretarySummaryText(items);
    const done = () => { setCopied(true); setTimeout(() => setCopied(false), 2000); };
    try { navigator.clipboard.writeText(text).then(done, () => { window.prompt('Copy this summary:', text); }); }
    catch (e) { window.prompt('Copy this summary:', text); }
  }

  return (
    <div className="page">
      <div className="row items-center mb-16" style={{gap: 12, flexWrap: 'wrap'}}>
        <div>
          <div className="up dim" style={{fontSize: 11}}>Secretary</div>
          <h1 className="serif" style={{margin: '2px 0 0', fontSize: 28, fontWeight: 500}}>
            {items.length ? items.length + ' thing' + (items.length === 1 ? '' : 's') + ' need attention' : 'Everything is up to date'}
          </h1>
          <div className="small dim" style={{marginTop: 4}}>
            {urgent ? urgent + ' urgent · ' : ''}Checked just now from your live data{snoozedCount ? ' · ' + snoozedCount + ' snoozed' : ''}
          </div>
        </div>
        <div className="grow"/>
        {snoozedCount > 0 && <Btn sz="sm" kind="ghost" onClick={clearSecretarySnoozes}>Show snoozed</Btn>}
        <Btn sz="sm" onClick={copy} disabled={!items.length}>{copied ? 'Copied ✓' : 'Copy summary'}</Btn>
      </div>

      {!items.length ? (
        <Card><Empty icon="✓" title="Nothing needs attention" sub="Deadlines, deals, rent, books and sync all look current."/></Card>
      ) : (
        <div className="col gap-16">
          {SECRETARY_GROUPS.map(g => {
            const gi = items.filter(i => i.group === g.key).sort((a, b) => rank[a.level] - rank[b.level]);
            if (!gi.length) return null;
            return (
              <Card key={g.key}>
                <CardHead title={g.label} meta={gi.length + ' item' + (gi.length === 1 ? '' : 's')}/>
                <div>
                  {gi.map(i => {
                    const lv = SECRETARY_LEVEL[i.level] || SECRETARY_LEVEL.low;
                    return (
                      <div key={i.key} className="row gap-12" style={{alignItems: 'center', padding: '12px 14px', borderBottom: '1px solid var(--rule-soft)'}}>
                        <span style={{flexShrink: 0, width: 64}}><Tag tone={lv.tone}>{lv.label}</Tag></span>
                        <div style={{flex: 1, minWidth: 0}}>
                          <div style={{fontWeight: 500}}>{i.text}</div>
                          {i.sub && <div className="small dim" style={{marginTop: 2, overflowWrap: 'anywhere'}}>{i.sub}</div>}
                        </div>
                        <div className="row gap-8" style={{flexShrink: 0}}>
                          <Btn sz="sm" kind="ghost" onClick={() => snoozeSecretaryItem(i.key)} title={'Hide for ' + SECRETARY_SNOOZE_DAYS + ' days'}>Not now</Btn>
                          <Btn sz="sm" kind="primary" onClick={() => open(i)}>{i.action || 'Open'}</Btn>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

Object.assign(window, {
  SecretaryScreen, buildSecretaryItems, getActiveSecretaryItems, snoozeSecretaryItem,
  clearSecretarySnoozes, secretarySummaryText, SECRETARY_STAGE_LIMITS,
});
