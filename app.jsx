function liveNetProfit(p) {
  const cp = (typeof computeCloseoutProfit === 'function') ? computeCloseoutProfit(p) : null;
  return cp != null ? cp : (p.grossProfit != null ? p.grossProfit : null);
}
// app.jsx — main shell with hash-based routing

const { useState, useEffect, useMemo } = React;

// Routing — simple hash-based
function useRoute() {
  const [hash, setHash] = useState(window.location.hash || '#/dashboard');
  useEffect(() => {
    const handler = () => setHash(window.location.hash || '#/dashboard');
    window.addEventListener('hashchange', handler);
    return () => window.removeEventListener('hashchange', handler);
  }, []);
  return hash.replace(/^#/, '') || '/dashboard';
}

function nav(path) {
  window.location.hash = path;
}
window.nav = nav;

// Always-visible sync status — discovery + live state, so saving is never a mystery.
const SYNC_VIS = {
  'local-only':  { dot: 'var(--ink-3)', label: 'Local only',     spin: false },
  'synced':      { dot: 'var(--sage)',  label: 'Saved',          spin: false },
  'dirty':       { dot: 'var(--ochre)', label: 'Unsaved',        spin: false },
  'syncing':     { dot: 'var(--blue)',  label: 'Syncing',        spin: true  },
  'remote-newer':{ dot: 'var(--ochre)', label: 'Sheet is newer', spin: false },
  'offline':     { dot: 'var(--ink-3)', label: 'Offline',        spin: false },
  'error':       { dot: 'var(--brick)', label: 'Sync error',     spin: false },
  'blocked':     { dot: 'var(--brick)', label: 'Save paused',    spin: false },
  'stale':       { dot: 'var(--brick)', label: 'Update required',spin: false },
  // Local disk write is failing (storage full). Outranks every other state — see
  // the gate in SyncEngine._set — so it must not fall through to the benign
  // 'local-only' default.
  'local-broken':{ dot: 'var(--brick)', label: 'Can’t save here', spin: false },
};

function relTime(iso) {
  if (!iso) return '';
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 45) return 'just now';
  if (s < 90) return '1m ago';
  if (s < 3600) return Math.round(s / 60) + 'm ago';
  if (s < 7200) return '1h ago';
  if (s < 86400) return Math.round(s / 3600) + 'h ago';
  return Math.round(s / 86400) + 'd ago';
}

// Two sync backends can be live: the legacy Google Sheets bridge and SharePoint.
// Status copy names whichever this device is actually using, so a SharePoint
// machine never gets told about a Sheet it no longer writes to.
function backendName(cap) {
  const sp = typeof SPSync !== 'undefined' && SPSync.liveOn && SPSync.liveOn();
  return sp ? 'SharePoint' : (cap ? 'The Google Sheet' : 'the Google Sheet');
}
function SyncIndicator() {
  const [, force] = React.useState(0);
  React.useEffect(() => {
    const off = SyncEngine.on(() => force(n => n + 1));
    const tick = setInterval(() => force(n => n + 1), 30000); // keep "saved 2m ago" fresh
    return () => { off(); clearInterval(tick); };
  }, []);

  const st = SyncEngine.status;
  const vis = SYNC_VIS[st] || SYNC_VIS['local-only'];
  const synced = st === 'synced' && SyncEngine.lastSyncedAt;
  const detail = st === 'synced' && SyncEngine.lastSyncedAt ? relTime(SyncEngine.lastSyncedAt)
    : st === 'local-only' ? 'set up sync'
    : SyncEngine.message || vis.label;

  function onClick() {
    if (st === 'local-broken') {
      alert('This computer\u2019s browser storage is full, so the app cannot save locally.\n\nYour recent changes are still in this tab and will go up to SharePoint. Keep this tab open until the status says Saved.\n\nTo free space: Settings \u2192 Integration \u2192 export a backup, then clear old browser data for this site.');
      return;
    }
    if (st === 'remote-newer') {
      if (confirm(backendName(true) + ' has newer data than this device.\n\nLoad that version? Your unsaved local changes will be replaced.\n\n(Cancel to keep local — then use Push on the Sync screen to overwrite ' + backendName() + '.)')) {
        SyncEngine.pullNow();
        return;
      }
    }
    if (st === 'stale') {
      alert('This device is running an outdated version of the app, so saving is paused — old versions can silently erase newer data (like close-out figures).\n\nTo update: hard-refresh this page.\n  Windows: Ctrl+Shift+R\n  Mac: Cmd+Shift+R\n\nYour edits on this device are kept and will save after the refresh.');
      return;
    }
    if ((st === 'error' || st === 'offline') && window.SPSync && SPSync.liveOn()) {
      // Re-authenticate interactively, then resume: retry the pending save if
      // there is one, otherwise refresh from SharePoint.
      // A click IS a gesture, so a token refresh here may legitimately prompt.
      SP.interactive(() => SP.signIn().then(() => SPSync.resume()).then(() => (SyncEngine.dirty ? SPSync.flush() : null))).catch(() => {});
      return;
    }
    if (st === 'error' || st === 'offline') { SyncEngine.openSync(); return; }
    if (st === 'blocked') {
      const localN = (Store.state.properties || []).length;
      if (confirm(`Saving is paused as a safety check.\n\nThis device has ${localN} propert${localN === 1 ? 'y' : 'ies'}, noticeably fewer than ${backendName()}. Saving now would REPLACE that data with what's on this device.\n\nOK = replace it anyway (use only if this device is correct).\nCancel = keep it and load its data here instead (recommended).`)) {
        SyncEngine.forcePush();
      } else {
        SyncEngine.pullNow();
      }
      return;
    }
    nav('/integration');
  }

  const title = st === 'local-only'
    ? 'Your data is saved only in this browser. Click to set up cross-device sync.'
    : st === 'synced' ? 'All changes saved to ' + backendName() + ' · click for sync settings'
    : st === 'remote-newer' ? backendName(true) + ' was updated on another device — click to load it'
    : st === 'blocked' ? 'Saving paused: this device has far fewer properties than ' + backendName() + ' — click to resolve'
    : st === 'stale' ? 'Outdated app version — hard-refresh this page to update and resume saving'
    : SyncEngine.message;

  return (
    <button onClick={onClick} title={title}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 7,
        padding: '5px 11px', borderRadius: 999, cursor: 'pointer',
        background: st === 'local-only' ? 'transparent' : 'var(--paper-2)',
        border: '1px solid ' + (st === 'error' || st === 'blocked' || st === 'stale' || st === 'local-broken' ? 'var(--brick)' : st === 'remote-newer' || st === 'dirty' ? 'var(--ochre)' : 'var(--rule)'),
        color: 'var(--ink-2)', fontFamily: 'inherit', fontSize: 12,
      }}>
      <span style={{
        width: 8, height: 8, borderRadius: '50%', background: vis.dot, flexShrink: 0,
        animation: vis.spin ? 'syncpulse 1s ease-in-out infinite' : 'none',
      }}/>
      <span style={{fontWeight: 500}}>{vis.label}</span>
      <span className="dim" style={{fontSize: 11}}>· {detail}</span>
    </button>
  );
}

const NAV = [
  { path: '/dashboard',    label: 'Dashboard' },
  { path: '/secretary',    label: 'Secretary' },
  { path: '/calendar',     label: 'Calendar' },
  { sep: true },
  { path: '/properties',   label: 'Properties' },
  { path: '/rent',         label: 'Rent Roll' },
  { path: '/rental-pnl',   label: 'Rental P&L' },
  { sep: true },
  { path: '/transactions', label: 'Transactions' },
  { path: '/contractors',  label: 'Contractors' },
  { path: '/spend-log',    label: 'Spend log' },
  { path: '/team',         label: 'Team' },
  { path: '/reports',      label: 'Reports' },
  { path: '/tax-binder',   label: 'Tax Binder' },
];

// View switch for the Properties workspace. List/Board are two views of the
// property set; 1031/Refi are the property-linked workflows, tucked here
// instead of cluttering the top nav.
function PropViewToggle({ view }) {
  const seg = (v, path, label) => (
    <button className={'seg__btn' + (view === v ? ' seg__btn--active' : '')}
      onClick={() => { if (view !== v) nav(path); }}>{label}</button>
  );
  return (
    <div className="seg">
      {seg('list', '/properties', '☰ List')}
      {seg('board', '/pipeline', '▦ Board')}
      <span style={{width:1, background:'var(--rule)', margin:'2px 4px', alignSelf:'stretch'}}/>
      {seg('1031', '/exch1031', '1031')}
      {seg('refi', '/refi', 'Refi')}
    </div>
  );
}

const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{
  "showSeedNote": true
}/*EDITMODE-END*/;

function SyncGate() {
  const [, force] = React.useState(0);
  React.useEffect(() => {
    const off = SyncEngine.on(() => force(n => n + 1));
    const t = setInterval(() => force(n => n + 1), 600);
    return () => { off(); clearInterval(t); };
  }, []);
  if (typeof SPSync === 'undefined' || !SPSync.blocking()) return null;
  const failed = SyncEngine.status === 'error' || SyncEngine.status === 'offline';
  return (
    <div style={{position: 'fixed', inset: 0, zIndex: 9000, background: 'rgba(28,26,23,0.55)', backdropFilter: 'blur(2px)', display: 'flex', alignItems: 'center', justifyContent: 'center'}}>
      <div className="card" style={{maxWidth: 460, margin: 16}}>
        <div className="card__body col gap-12">
          <div style={{fontSize: 17, fontWeight: 600}}>{failed ? 'Cannot reach SharePoint' : 'Loading the latest from SharePoint…'}</div>
          <div className="small" style={{color: 'var(--ink-2)', lineHeight: 1.6}}>
            {failed
              ? 'This computer has not been able to load current data. Editing now risks overwriting work done elsewhere, so saving is held until it reconnects.'
              : 'Editing is paused for a moment so this computer knows what everyone else has changed. Without that, your first save could overwrite their work.'}
          </div>
          <div className="row gap-8">
            {failed && <Btn kind="primary" onClick={() => SP.interactive(() => SPSync.resume()).catch(() => {})}>Try again</Btn>}
            {failed && <Btn kind="ghost" onClick={() => { if (confirm('Work without SharePoint?\n\nYour changes stay on this computer and are not shared until it reconnects. If someone else edits the same records meanwhile, you will have conflicts to review.')) SPSync.workOffline(); }}>Work offline anyway</Btn>}
          </div>
        </div>
      </div>
    </div>
  );
}

// Evaluated ONCE at module scope (app.jsx loads after tweaks-panel.jsx), so the
// hook call below is never conditional across renders — it is a fixed property of
// this page load.
const TWEAKS_READY = typeof useTweaks === 'function' && typeof TweaksPanel === 'function';

// Refusals from the data layer, on screen. Before this, a mutation that declined to
// write (blank name, missing date, record deleted elsewhere) closed the dialog and
// said nothing — the single biggest source of "it doesn't save and gives no error".
function SaveWarnings() {
  useStore();
  const list = Store.warnings || [];
  if (!list.length) return null;
  return (
    <div className="savewarn">
      {list.map(w => (
        <div key={w.id} className="savewarn__item">
          <span className="savewarn__mark">!</span>
          <span className="grow">{w.msg}</span>
          <button className="savewarn__x" onClick={() => Store.clearWarning(w.id)} aria-label="Dismiss">×</button>
        </div>
      ))}
    </div>
  );
}

function App() {
  const store = useStore();
  const route = useRoute();
  // The Tweaks panel is a design-time affordance, not part of the product. It is
  // also the LAST module loaded before this one, so if a script fetch loses the
  // race on a slow connection it is the one that goes missing — and calling a
  // missing hook here used to throw during render, unmounting the entire app and
  // leaving a blank page. Degrade instead: the app runs, the panel just isn't there.
  const tweaksReady = TWEAKS_READY;
  const [t, setTweak] = tweaksReady ? useTweaks(TWEAK_DEFAULTS) : [TWEAK_DEFAULTS, () => {}];
  const [searchOpen, setSearchOpen] = React.useState(false);

  // Boot the sync engine once (auto-pull on open / auto-push on change when configured).
  React.useEffect(() => { SyncEngine.start(); }, []);

  // Global Cmd+K / Ctrl+K / '/' listener
  React.useEffect(() => {
    const handler = (e) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        setSearchOpen(true);
      } else if (e.key === '/' && e.target.tagName !== 'INPUT' && e.target.tagName !== 'TEXTAREA' && e.target.tagName !== 'SELECT' && !e.target.isContentEditable) {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  // Counts for nav badges
  const counts = useMemo(() => {
    const month = getCurrentMonth();
    const monthLedger = getLedgerForMonth(month);
    const vacateDue = monthLedger.filter(r => r.status === 'vacate-due').length;
    const untagged = untaggedTransactions().length;
    const today = TODAY();
    const tasksDue = (Store.state.reminders || []).filter(r => !r.done && r.dueDate && daysBetween(today, r.dueDate) <= 7).length;
    return { vacateDue, untagged, tasksDue };
  }, [store]);

  // Urgent Secretary items for the nav badge. Computed every render (not in the memo
  // above): useStore() returns the same mutated state object, so a memo keyed on it goes stale.
  try { counts.secretary = typeof getActiveSecretaryItems === 'function' ? getActiveSecretaryItems().filter(i => i.level === 'high').length : 0; } catch (e) { counts.secretary = 0; }

  // Route resolution
  const segs = route.split('/').filter(Boolean);
  const top = segs[0] || 'dashboard';

  let screen;
  if (top === 'property') {
    screen = <PropertyScreen propertyId={segs[1]} subtab={segs[2] || 'capture'} />;
  } else if (top === 'dashboard') {
    screen = <DashboardScreen />;
  } else if (top === 'secretary') {
    screen = typeof SecretaryScreen === 'function' ? <SecretaryScreen /> : <DashboardScreen />;
  } else if (top === 'calendar') {
    screen = <CalendarScreen />;
  } else if (top === 'rent') {
    screen = <RentRollScreen />;
  } else if (top === 'rental-pnl') {
    screen = <RentalPnlScreen />;
  } else if (top === 'pipeline') {
    screen = <PipelineScreen />;
  } else if (top === 'properties') {
    screen = <PropertiesListScreen />;
  } else if (top === 'transactions') {
    screen = <TransactionsScreen />;
  } else if (top === 'bank-import') {
    screen = <BankImportScreen />;
  } else if (top === 'contractors') {
    screen = <ContractorsScreen />;
  } else if (top === 'spend-log') {
    screen = <SpendLogScreen />;
  } else if (top === 'team') {
    screen = <TeamScreen />;
  } else if (top === 'exch1031') {
    screen = <Exch1031Screen />;
  } else if (top === 'refi') {
    screen = <RefiScreen />;
  } else if (top === 'notice') {
    screen = <NoticeScreen />;
  } else if (top === 'reports') {
    screen = <ReportsScreen />;
  } else if (top === 'tax-binder') {
    screen = <TaxBinderScreen />;
  } else if (top === 'reconcile') {
    screen = <ReconcileScreen />;
  } else if (top === 'settings') {
    screen = <SettingsScreen />;
  } else if (top === 'integration') {
    screen = <IntegrationScreen />;
  } else {
    screen = <DashboardScreen />;
  }

  return (
    <div className="app">
      <SyncGate />
      <OfflineBar />
      <SaveWarnings />
      <header className="topbar">
        <div className="topbar__row">
          <AtmoreLogo />
          <div className="grow" />
          <div className="row gap-12 items-center">
            <span className="small dim">Today · {fmtDate(TODAY(), {full:true})}</span>
            <SyncIndicator />
            <button onClick={() => setSearchOpen(true)}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 8,
                padding: '6px 12px', background: 'var(--paper-2)',
                border: '1px solid var(--rule)', borderRadius: 6,
                cursor: 'pointer', color: 'var(--ink-3)',
                fontFamily: 'inherit', fontSize: 13, minWidth: 200,
              }}>
              <span>⌕</span><span>Search…</span><span style={{flex: 1}}/>
              <span className="kbd" style={{fontFamily: 'IBM Plex Mono, monospace', fontSize: 10}}>⌘K</span>
            </button>
            <Btn sz="sm" kind="ghost" onClick={() => nav('/bank-import')}>⤓ Bank import</Btn>
            <Btn sz="sm" kind="ghost" onClick={() => nav('/settings')} title="Settings & integration">⚙</Btn>
          </div>
        </div>
        <nav className="topbar__tabs">
          {NAV.map((n, i) => {
            if (n.sep) return <div key={'sep'+i} style={{width:1, background:'var(--rule)', margin:'6px 12px 12px', alignSelf:'stretch'}}/>;
            const active = (top === n.path.slice(1)) || (['property','pipeline','exch1031','refi'].includes(top) && n.path === '/properties');
            let count = null, alert = false;
            if (n.path === '/rent' && counts.vacateDue) { count = counts.vacateDue; alert = true; }
            if (n.path === '/transactions' && counts.untagged) { count = counts.untagged; alert = true; }
            if (n.path === '/calendar' && counts.tasksDue) { count = counts.tasksDue; alert = true; }
            if (n.path === '/secretary' && counts.secretary) { count = counts.secretary; alert = true; }
            return (
              <div key={n.path}
                onClick={() => nav(n.path)}
                className={'tab' + (active ? ' tab--active' : '') + (alert ? ' tab--alert' : '')}>
                {n.label}
                {count != null && <span className="tab__count">{count}</span>}
              </div>
            );
          })}
        </nav>
      </header>

      <main className="page">{screen}</main>

      {tweaksReady ? (
      <TweaksPanel>
        <TweakSection label="Prototype controls" />
        <TweakButton label="Reset to seed data" onClick={() => Store.reset()} />
        <TweakButton label="Start with blank workspace" onClick={() => {
          if (confirm('Wipe all local data and start fresh? (This won\'t touch your Google Sheet.)')) Store.blank();
        }} />
        <p className="small dim" style={{margin:'8px 0', lineHeight: 1.5}}>
          The prototype writes changes to your browser's local storage. Reset to bring back the original seed data.
        </p>
        <TweakSection label="Data source"/>
        <p className="small dim" style={{margin:'4px 0', lineHeight:1.5}}>
          Live data goes to SharePoint (or the Google Sheets bridge, if that is still this device's backend). Seed data here is a snapshot of your real spreadsheets.
        </p>
      </TweaksPanel>
      ) : null}
      {searchOpen && <GlobalSearch onClose={() => setSearchOpen(false)}/>}
    </div>
  );
}

// Simple properties list screen (entry point to property detail)
// Available columns for the Properties table
const PROP_COLUMNS = [
  { key: 'stage',          label: 'Stage',          alwaysShow: true,
    render: (p) => <StatusBadge code={p.statusCode} full/>,
    sortValue: (p) => p.statusCode },
  { key: 'address',        label: 'Address',        alwaysShow: true,
    render: (p) => <span className="addr">{p.address}</span>,
    sortValue: (p) => (p.address || '').toLowerCase() },
  { key: 'type',           label: 'Type',           default: true,
    render: (p) => <span className="small">{p.type}</span>,
    sortValue: (p) => p.type || '' },
  { key: 'city',           label: 'City',           default: true,
    render: (p) => <span className="small dim">{p.city}</span>,
    sortValue: (p) => (p.city || '').toLowerCase() },
  { key: 'assigned',       label: 'Assigned',       default: true,
    render: (p) => p.assigned ? <span className="row gap-6 items-center"><Av name={p.assigned}/><span className="small">{p.assigned}</span></span> : <span className="dim small">—</span>,
    sortValue: (p) => p.assigned || '' },
  { key: 'loan',           label: 'Loan',           default: true,
    render: (p) => <span className="small dim">{p.loanType || '—'}</span>,
    sortValue: (p) => p.loanType || '' },
  { key: 'purchase',       label: 'Purchase',       default: true, numeric: true,
    render: (p) => <span className="small mono">{p.purchasePrice ? fmtMoney(Math.abs(p.purchasePrice)) : '—'}</span>,
    sortValue: (p) => Math.abs(p.purchasePrice || 0) },
  { key: 'rehab',          label: 'Rehab',          default: true, numeric: true,
    render: (p) => <span className="small mono">{p.rehab ? fmtMoney(p.rehab) : '—'}</span>,
    sortValue: (p) => p.rehab || 0 },
  { key: 'vestingLLC',     label: 'Vesting LLC',    numeric: false,
    render: (p) => <span className="small dim">{p.vestingLLC || '—'}</span>,
    sortValue: (p) => p.vestingLLC || '' },
  { key: 'county',         label: 'County',
    render: (p) => <span className="small dim">{p.county || '—'}</span>,
    sortValue: (p) => p.county || '' },
  { key: 'state',          label: 'State',
    render: (p) => <span className="small dim">{p.state || '—'}</span>,
    sortValue: (p) => p.state || '' },
  { key: 'zip',            label: 'Zip',
    render: (p) => <span className="small mono dim">{p.zip || '—'}</span>,
    sortValue: (p) => p.zip || '' },
  { key: 'lockbox',        label: 'Lockbox',
    render: (p) => <span className="small mono dim">{p.lockbox || '—'}</span>,
    sortValue: (p) => p.lockbox || '' },
  { key: 'ddDate',         label: 'DD date',
    render: (p) => <span className="small mono dim">{fmtDate(p.ddDate)}</span>,
    sortValue: (p) => p.ddDate || '' },
  { key: 'signingDate',    label: 'Signing',
    render: (p) => <span className="small mono dim">{fmtDate(p.signingDate)}{fmtClock(p.closingTime) ? ' · ' + fmtClock(p.closingTime) : ''}</span>,
    sortValue: (p) => p.signingDate || '' },
  { key: 'purchaseDate',   label: 'Purchase date',
    render: (p) => <span className="small mono dim">{fmtDate(p.purchaseDate)}</span>,
    sortValue: (p) => p.purchaseDate || '' },
  { key: 'salesDate',      label: 'Sale date',
    render: (p) => <span className="small mono dim">{fmtDate(p.salesDate)}</span>,
    sortValue: (p) => p.salesDate || '' },
  { key: 'salesPrice',     label: 'Sale price',     numeric: true,
    render: (p) => <span className="small mono">{p.salesPrice ? fmtMoney(p.salesPrice) : '—'}</span>,
    sortValue: (p) => p.salesPrice || 0 },
  // Recalculated, not the value stamped at save time.
  { key: 'grossProfit',    label: 'Net profit',     numeric: true,
    render: (p) => { const v = liveNetProfit(p); return <span className="small mono" style={{color: v > 0 ? 'var(--sage)' : v < 0 ? 'var(--brick)' : 'var(--ink-3)'}}>{v ? fmtMoney(v, {sign: true}) : '—'}</span>; },
    sortValue: (p) => liveNetProfit(p) || 0 },
  { key: 'attorney',       label: 'Attorney',
    render: (p) => <span className="small dim">{p.attorney || '—'}</span>,
    sortValue: (p) => p.attorney || '' },
  // Sale side — filled when the property goes under contract with a buyer.
  { key: 'buyerDDDate',    label: 'Buyer DD date',
    render: (p) => <span className="small mono dim">{fmtDate(p.buyerDDDate)}</span>,
    sortValue: (p) => p.buyerDDDate || '' },
  { key: 'saleSigningDate', label: 'Sale signing',
    render: (p) => <span className="small mono dim">{fmtDate(p.saleSigningDate)}{p.saleSigningDate && fmtClock(p.saleSigningTime) ? ' · ' + fmtClock(p.saleSigningTime) : ''}</span>,
    sortValue: (p) => (p.saleSigningDate || '') + (p.saleSigningTime || '') },
  { key: 'saleAttorney',   label: 'Sale attorney',
    render: (p) => <span className="small dim">{p.saleAttorney || '—'}</span>,
    sortValue: (p) => p.saleAttorney || '' },
  { key: 'daysInStage',    label: 'Days in stage',  numeric: true,
    render: (p) => { const d = daysInCurrentStage(p); return <span className="small mono dim">{d != null ? d + 'd' : '—'}</span>; },
    sortValue: (p) => daysInCurrentStage(p) ?? -1 },
  { key: 'driveUrl',       label: 'Drive folder',
    render: (p) => p.driveUrl ? <a className="small" href={p.driveUrl} target="_blank" onClick={e => e.stopPropagation()}>↗</a> : <span className="small dim">—</span>,
    sortValue: (p) => p.driveUrl ? 1 : 0 },
  { key: 'notes',          label: 'Notes',
    render: (p) => <span className="small dim">{(p.notes || '—').slice(0, 60)}{(p.notes || '').length > 60 ? '…' : ''}</span>,
    sortValue: (p) => p.notes || '' },
];

const PROP_COLS_KEY = 'atmore-prop-columns-v1';

function PropertiesListScreen() {
  const store = useStore();
  const [filter, setFilter] = useState('');
  const [focus, setFocus] = useState(() => takeFocus('properties'));
  const [stage, setStage] = useState('all');
  const [showArchive, setShowArchive] = useState(false);
  const [adding, setAdding] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [sortKey, setSortKey] = useState('stage');
  const [sortDir, setSortDir] = useState('asc');
  const [visibleCols, setVisibleCols] = useState(() => {
    try {
      const saved = localStorage.getItem(PROP_COLS_KEY);
      if (saved) return JSON.parse(saved);
    } catch (e) {}
    return PROP_COLUMNS.filter(c => c.default || c.alwaysShow).map(c => c.key);
  });

  function toggleCol(key) {
    const col = PROP_COLUMNS.find(c => c.key === key);
    if (col?.alwaysShow) return;
    let next;
    if (visibleCols.includes(key)) next = visibleCols.filter(k => k !== key);
    else next = [...visibleCols, key];
    setVisibleCols(next);
    localStorage.setItem(PROP_COLS_KEY, JSON.stringify(next));
  }

  function resetCols() {
    const next = PROP_COLUMNS.filter(c => c.default || c.alwaysShow).map(c => c.key);
    setVisibleCols(next);
    localStorage.setItem(PROP_COLS_KEY, JSON.stringify(next));
  }

  // Preserve canonical column order
  const activeCols = PROP_COLUMNS.filter(c => visibleCols.includes(c.key));

  function clickHeader(key) {
    if (sortKey === key) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortKey(key); setSortDir('asc'); }
  }

  const sortCol = PROP_COLUMNS.find(c => c.key === sortKey);
  const archiveCodes = getStatuses().filter(s => s.lane === 'archive').map(s => s.code);
  const rentalCodes = getStatuses().filter(s => s.lane === 'rental').map(s => s.code);
  const focusSet = focus ? new Set(liveFocusIds(focus)) : null;
  const props = store.properties.filter(p => {
    if (focusSet) {
      if (!focusSet.has(p.id)) return false;
      if (filter && !String(p.address || '').toLowerCase().includes(filter.toLowerCase())) return false;
      return true;
    }
    const archived = archiveCodes.includes(p.statusCode);
    if (archived && !showArchive) return false;
    if (!archived && stage !== 'all' && p.statusCode !== stage) return false;
    if (archived && stage !== 'all' && stage !== p.statusCode) return false;
    if (filter && !String(p.address || '').toLowerCase().includes(filter.toLowerCase())) return false;
    return true;
  }).sort((a, b) => {
    if (!sortCol) return 0;
    const av = sortCol.sortValue(a);
    const bv = sortCol.sortValue(b);
    let cmp;
    if (typeof av === 'number' && typeof bv === 'number') cmp = av - bv;
    else cmp = String(av).localeCompare(String(bv));
    return sortDir === 'asc' ? cmp : -cmp;
  });

  const activeProps = store.properties.filter(p => !archiveCodes.includes(p.statusCode));
  const archivedCount = store.properties.filter(p => archiveCodes.includes(p.statusCode)).length;
  const stages = ['all', ...STATUS_ORDER, ...rentalCodes, ...(showArchive ? archiveCodes : [])];
  const stageCounts = {};
  store.properties.forEach(p => { stageCounts[p.statusCode] = (stageCounts[p.statusCode]||0)+1; });

  const orphanCounts = {
    tenants: (store.tenants || []).length,
    ledger: (store.rentLedger || []).length,
    tagged: (store.transactions || []).filter(t => t.project).length,
  };
  const looksWiped = store.properties.length === 0 &&
    (orphanCounts.tenants > 0 || orphanCounts.ledger > 0 || orphanCounts.tagged > 0);

  return (
    <div>
      <div className="section-h">
        <div>
          <div className="crumbs">Properties</div>
          <h1>All properties · {activeProps.length}{showArchive ? ` + ${archivedCount} archived` : ''}</h1>
        </div>
        <div className="row gap-8 items-center">
          <PropViewToggle view="list"/>
          <Btn kind="ghost" sz="sm" onClick={() => {
            // Export EVERY property field. SHEET_SCHEMA.Properties.rowSource folds in
            // insurance, loan, tax and HOA detail; columns lists every field + label.
            // Scope to the rows currently shown (respects filter/search/archive).
            const schema = window.SHEET_SCHEMA && window.SHEET_SCHEMA.Properties;
            const visibleIds = new Set(props.map(p => p.id));
            const flat = schema ? schema.rowSource(store).filter(r => visibleIds.has(r.id)) : props;
            const cols = schema
              ? schema.columns.map(c => ({ key: c.key, label: c.label }))
              : [{ key: 'address', label: 'Address' }];
            downloadCSV('properties.csv', flat, cols);
          }}>⤓ Export CSV</Btn>
          <Tag tone={showArchive ? 'solid-blue' : 'ghost'} style={{cursor: 'pointer'}}>
            <span onClick={() => setShowArchive(v => !v)}>{showArchive ? '✓ ' : ''}Show archive ({archivedCount})</span>
          </Tag>
          <Btn onClick={() => setAdding(true)}>+ Add property</Btn>
        </div>
      </div>

      {looksWiped && (
        <Card className="mb-16">
          <div className="card__body col gap-8" style={{background: 'rgba(155,44,44,0.07)', borderLeft: '3px solid var(--brick)'}}>
            <div style={{fontWeight: 600}}>⚠ This looks like lost data, not an empty portfolio</div>
            <div className="small" style={{lineHeight: 1.6, textWrap: 'pretty'}}>
              There are no properties on this computer, but it still holds{' '}
              {orphanCounts.tenants > 0 && <><strong>{orphanCounts.tenants}</strong> tenant{orphanCounts.tenants === 1 ? '' : 's'}</>}
              {orphanCounts.tenants > 0 && (orphanCounts.ledger > 0 || orphanCounts.tagged > 0) ? ', ' : ''}
              {orphanCounts.ledger > 0 && <><strong>{orphanCounts.ledger}</strong> rent ledger row{orphanCounts.ledger === 1 ? '' : 's'}</>}
              {orphanCounts.ledger > 0 && orphanCounts.tagged > 0 ? ', and ' : ''}
              {orphanCounts.tagged > 0 && <><strong>{orphanCounts.tagged}</strong> transaction{orphanCounts.tagged === 1 ? '' : 's'} tagged to a property</>}
              {' '}— records that can only exist if properties were here. Saving is paused so this can't overwrite the shared copy.
            </div>
            <div className="small" style={{lineHeight: 1.6, textWrap: 'pretty'}}>
              <strong>To recover:</strong> if another computer still shows its properties, pause its sync before it pulls — its copy is the best one.
              Otherwise restore the Sheet from its version history (File → Version history), then pull here.
              Stale deletion records left by the wipe have been discarded automatically, so a restore won't be eaten by them.
            </div>
            <div className="row gap-8">
              <Btn sz="sm" onClick={() => nav('/integration')}>Open sync settings</Btn>
              <Btn sz="sm" kind="ghost" onClick={() => nav('/reconcile')}>Compare with the Sheet</Btn>
            </div>
          </div>
        </Card>
      )}

      <Card className="mb-16">
        {focus ? (
          <div className="card__body row gap-12 items-center wrap" style={{background: focusSet && focusSet.size === 0 ? 'rgba(74,122,86,0.08)' : 'rgba(154,102,24,0.06)', borderLeft: '3px solid ' + (focusSet && focusSet.size === 0 ? 'var(--sage)' : 'var(--ochre)')}}>
            {focusSet && focusSet.size === 0 ? (
              <span style={{fontWeight: 500}}>✓ All flagged properties resolved</span>
            ) : (
              <span style={{fontWeight: 500}}>Showing {props.length} flagged propert{props.length === 1 ? 'y' : 'ies'}{focusSet && focusSet.size > props.length ? ` of ${focusSet.size}` : ''}</span>
            )}
            <span className="small dim" style={{textWrap: 'pretty'}}>— {focus.label}</span>
            <div className="grow" />
            {!(focusSet && focusSet.size === 0) && <input className="input" placeholder="Search within…" value={filter} onChange={e => setFilter(e.target.value)} style={{flex: '0 1 220px'}}/>}
            <Btn sz="sm" kind="ghost" onClick={() => { setFocus(null); setFilter(''); }}>Show all properties</Btn>
          </div>
        ) : (
          <div className="card__body row gap-12 items-center wrap">
            <input className="input" placeholder="Search address, city…" value={filter} onChange={e => setFilter(e.target.value)} style={{flex:'1 1 240px'}}/>
            <Segmented value={stage} options={stages.map(s => ({value:s, label: s==='all' ? `All (${activeProps.length})` : `${s} (${stageCounts[s]||0})`}))} onChange={setStage}/>
            <div className="grow" />
            <div style={{position: 'relative'}}>
            <Btn sz="sm" kind="ghost" onClick={() => setColumnsOpen(v => !v)}>Columns ▾</Btn>
            {columnsOpen && (
              <>
                <div onClick={() => setColumnsOpen(false)} style={{position: 'fixed', inset: 0, zIndex: 40}}/>
                <div style={{
                  position: 'absolute', top: '100%', right: 0, marginTop: 4, zIndex: 41,
                  background: 'var(--paper)', border: '1px solid var(--rule)',
                  borderRadius: 6, boxShadow: '0 6px 24px rgba(28,26,20,0.15)',
                  minWidth: 240, maxHeight: 480, overflowY: 'auto',
                  padding: '6px 0',
                }}>
                  <div className="row between items-center" style={{padding: '6px 14px', borderBottom: '1px solid var(--rule)'}}>
                    <span className="up dim">Columns</span>
                    <button onClick={resetCols} className="tiny" style={{background: 'transparent', border: 'none', color: 'var(--blue)', cursor: 'pointer', fontFamily: 'inherit'}}>Reset</button>
                  </div>
                  {PROP_COLUMNS.map(c => {
                    const isOn = visibleCols.includes(c.key);
                    return (
                      <label key={c.key} className="row gap-8 items-center"
                        style={{padding: '6px 14px', cursor: c.alwaysShow ? 'default' : 'pointer', opacity: c.alwaysShow ? 0.6 : 1, fontSize: 13}}
                        onMouseOver={e => { if (!c.alwaysShow) e.currentTarget.style.background = 'var(--paper-3)'; }}
                        onMouseOut={e => e.currentTarget.style.background = 'transparent'}>
                        <input type="checkbox" checked={isOn} disabled={c.alwaysShow} onChange={() => toggleCol(c.key)}/>
                        <span>{c.label}</span>
                        {c.alwaysShow && <span className="tiny dim" style={{marginLeft: 'auto'}}>required</span>}
                      </label>
                    );
                  })}
                </div>
              </>
            )}
          </div>
          <span className="small dim">Showing {props.length}</span>
          </div>
        )}
      </Card>

      <Card>
        {focus && props.length === 0 ? (
          <Empty icon="✓" title="Nothing left to review"
            sub="Every flagged property has been corrected. Use “Show all properties” above to return to the full list."/>
        ) : (
        <table className="tbl">
          <thead>
            <tr>
              {activeCols.map(c => (
                <th key={c.key} className={c.numeric ? 'num' : ''}
                  style={{cursor: 'pointer', userSelect: 'none'}}
                  onClick={() => clickHeader(c.key)}>
                  {c.label}
                  {sortKey === c.key && <span style={{marginLeft: 4, color: 'var(--blue)'}}>{sortDir === 'asc' ? '▲' : '▼'}</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {props.map(p => (
              <tr key={p.id} onClick={() => nav('/property/'+p.id)}>
                {activeCols.map(c => (
                  <td key={c.key} className={c.numeric ? 'num' : ''}>{c.render(p)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        )}
      </Card>
      {adding && <AddPropertyModal onClose={() => setAdding(false)}/>}
    </div>
  );
}

window.PropertiesListScreen = PropertiesListScreen;

// A module that fails to arrive must not produce a blank cream page with no
// explanation — that is indistinguishable from "the app is broken" and there is
// nothing on screen to act on. Show what happened and offer a reload.
class AppBoundary extends React.Component {
  constructor(p) { super(p); this.state = { err: null }; }
  static getDerivedStateFromError(err) { return { err }; }
  render() {
    if (!this.state.err) return this.props.children;
    return (
      <div style={{padding: '60px 40px', fontFamily: 'IBM Plex Sans, system-ui, sans-serif', color: 'var(--ink, #2b2925)', maxWidth: 620}}>
        <h1 style={{fontSize: 22, marginBottom: 10}}>The app didn’t finish loading</h1>
        <p style={{lineHeight: 1.6, marginBottom: 18}}>
          Part of the app failed to load. Your data is safe on this computer and in SharePoint — nothing has been changed. Reloading almost always fixes it.
        </p>
        <button onClick={() => window.location.reload()} style={{padding: '9px 16px', fontSize: 14, cursor: 'pointer', background: 'var(--blue-deep, #34637f)', color: '#fff', border: 0, borderRadius: 4}}>Reload</button>
        <pre style={{marginTop: 22, fontSize: 11, opacity: 0.6, whiteSpace: 'pre-wrap'}}>{String(this.state.err && (this.state.err.message || this.state.err))}</pre>
      </div>
    );
  }
}

ReactDOM.createRoot(document.getElementById('root')).render(<AppBoundary><App /></AppBoundary>);
