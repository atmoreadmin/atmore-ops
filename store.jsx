// store.jsx — data layer with localStorage persistence
// All mutations go through Store.update(fn) so React re-renders.
// SEED is loaded from seed.js (window.SEED).

const STORAGE_KEY = 'atmore-ops-v1';

// Clean-start worked example — 8115 Tremaine Ct, Unit A. Real HUD-1 figures,
// structured the new way: DD fees and EMD captured explicitly, loan payoff kept
// OUT of profit. Net profit resolves to $33,689.
//   Cost basis = |price| + |fees| − |credits| + rehab + interest = 91,817.19
//   Net proceeds = price − |fees| − |credits| + DD collected = 125,506.16
//   Net profit = 33,688.97  → stored rounded as 33,689
function CLEAN_START_TREMAINE() {
  return {
    id: 'p-tremaine', address: '8115 Tremaine Ct A', type: 'Flip',
    status: 'I - Sold', statusCode: 'I',
    city: 'Charlotte', county: 'Mecklenburg', state: 'NC', zip: 28227,
    assigned: '', loanType: 'LendingHome', lockbox: '',
    ddDate: null, signingDate: '2020-08-28', purchaseDate: '2020-08-28',
    // ── Acquisition (buy side) ──
    purchasePrice: -69000,        // contract price, HUD line 101
    purchaseFees: -4803.12,       // buyer closing costs + HOA proration (line 120 − price)
    purchaseCredits: 0,
    purchaseLoan: -55200,         // new loan, HUD line 202
    acqEarnest: 0,                // no EMD on the purchase
    acqDDFee: -3000,              // DD fee paid (already inside price — informational)
    acqExchangeFunds: 0,
    purchaseFeeItems: [],
    // ── Holding ──
    rehab: 9285.57, rehabFunds: 0, interest: 8728.50,
    // ── Disposition (sell side) ──
    listPrice: null,
    salesDate: '2025-08-18',
    salesPrice: 130000,           // HUD line 401
    salesFees: -5493.84,          // seller closing costs & prorations, net
    salesCredits: 0,
    salesLoanPayoff: -55412.10,   // repaid borrowed funds — NOT a profit cost
    saleDDCollected: 1000,        // DD fee collected from buyer — counts as income
    saleEarnest: 1000,            // buyer EMD (nets through closing — informational)
    saleFeeItems: [],
    buyerDDDate: null,
    // ── Result ──
    grossProfit: 33689,           // net profit (DD collected in, payoff out)
    atmoreLoanPayoff: null, exchangeFunds: 0, interestCredit: null, failedReason: null,
    hoaName: '', hoaWebsite: '', hoaUser: '', hoaPass: '',
    vestingLLC: 'Atmore Properties LLC',
    attorney: '', attorneyContact: '',
    stageHistory: [{ from: null, to: 'I', at: '2020-08-28', note: 'Imported from HUD-1', by: 'import' }],
  };
}

// Breadcrumb tracer: a hung tab can't be read from the console, so each step of a
// save stamps localStorage. Whatever the LAST breadcrumb is names the step that hung.
window.BC = function (step) {
  try {
    const k = 'atmore-trace';
    const list = JSON.parse(localStorage.getItem(k) || '[]');
    list.push(new Date().toISOString().slice(11, 23) + ' ' + step);
    localStorage.setItem(k, JSON.stringify(list.slice(-40)));
  } catch (e) {}
};

const Store = {
  state: null,
  subs: new Set(),

  // The store's shape guarantee, in ONE place. Every collection the app
  // dereferences unguarded must exist as an array (and the keyed maps as objects)
  // no matter where the state came from: an older saved store, a pull that rebuilt
  // state wholesale, or a restored backup. Keeping this list inside load() meant a
  // second list had to be kept in step elsewhere — exactly the drift that produced
  // two crash-on-open bugs. Inline literal, not derived from MERGED_COLLECTIONS:
  // load() runs at module top level, before sync.jsx publishes that map (same
  // reason dedupeIds inlines its specs). It enumerates the STORE's collections,
  // a superset of the synced ones — hoas, accounts, team and autoTagRules never
  // sync but are read just as unguardedly.
  COLLECTIONS: [
    'properties', 'transactions', 'tenants', 'rentLedger', 'contractors', 'refis',
    'exchanges', 'leads', 'offers', 'reminders', 'maintenance', 'webAccounts',
    'spendLog', 'employees', 'timeOff', 'tombstones',
    'hoas', 'accounts', 'team', 'autoTagRules', 'statuses',
  ],
  ensureShape(state) {
    if (!state || typeof state !== 'object') return state;
    this.COLLECTIONS.forEach(k => { if (!Array.isArray(state[k])) state[k] = []; });
    // Deletion bookkeeping is local-only and must never be lost by an apply path.
    // Losing _tombAuditV2 re-fires the one-time audit and clears real deletion records;
    // losing _intentSince silently reinstates the retired size heuristic.
    if (!Array.isArray(state._intentDeletes)) state._intentDeletes = (this.state && this.state._intentDeletes) || [];
    if (!state._intentSince && this.state && this.state._intentSince) state._intentSince = this.state._intentSince;
    if (!state._tombAuditV2 && this.state && this.state._tombAuditV2) state._tombAuditV2 = true;
    if (!state.lists || typeof state.lists !== 'object') state.lists = {};
    if (!state.completedEvents || typeof state.completedEvents !== 'object') state.completedEvents = {};
    if (!state.uiState || typeof state.uiState !== 'object') state.uiState = { selectedPropertyId: null, propertyTab: 'summary' };
    // Legacy property aliases with no sheet column — see foldLegacyPropDDFields. Run here
    // (not only at load) so an import, a pull, or a cross-tab rehydrate can't reintroduce them.
    try { foldLegacyPropDDFields(state); } catch (e) {}
    return state;
  },

  // IndexedDB is the primary local copy. localStorage is capped at ~5 MB and shared by
  // every page on the origin (all of atmoreadmin.github.io), so a real-sized ledger
  // overflowed it and the app declared "storage full" — while the tab's memory was
  // the only copy. IDB holds hundreds of MB. localStorage stays as a synchronous
  // mirror so first paint never waits on an async read.
  _idb: null,
  _idbOpen() {
    if (this._idb) return this._idb;
    this._idb = new Promise((res, rej) => {
      try {
        if (!window.indexedDB) return rej(new Error('no indexedDB'));
        const req = indexedDB.open('atmore-ops', 1);
        req.onupgradeneeded = () => { req.result.createObjectStore('kv'); };
        req.onsuccess = () => res(req.result);
        req.onerror = () => rej(req.error || new Error('idb open failed'));
        req.onblocked = () => rej(new Error('idb blocked'));
      } catch (e) { rej(e); }
    });
    return this._idb;
  },
  async _idbGet(key) {
    const db = await this._idbOpen();
    return new Promise((res, rej) => {
      const tx = db.transaction('kv', 'readonly'); const rq = tx.objectStore('kv').get(key);
      rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error);
    });
  },
  async _idbPut(key, val) {
    const db = await this._idbOpen();
    return new Promise((res, rej) => {
      const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(val, key);
      tx.oncomplete = () => res(true); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('idb aborted'));
    });
  },
  async _idbDel(key) {
    try { const db = await this._idbOpen(); await new Promise((res) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').delete(key); tx.oncomplete = res; tx.onerror = res; }); } catch (e) {}
  },
  // After the synchronous load, adopt the IDB copy when it is NEWER than what
  // localStorage had (or localStorage had nothing usable) — that is exactly the case
  // where localStorage was full and the last real saves only landed in IDB.
  _adoptIDB(lsSavedAt) {
    this._idbGet(STORAGE_KEY).then(raw => {
      if (!raw) return;
      const env = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (!env || !env.data || !Array.isArray(env.data.properties)) return;
      if ((env.savedAt || 0) <= (lsSavedAt || 0)) return;
      if (this._mutatedSinceLoad) { console.warn('Store: newer IndexedDB copy found but this tab already has edits — keeping the tab\u2019s state'); return; }
      this.state = this.ensureShape(env.data);
      if (!this.state.uiState) this.state.uiState = { selectedPropertyId: null, propertyTab: 'summary' };
      console.warn('Store: restored newer local copy from IndexedDB (' + new Date(env.savedAt).toLocaleString() + ')');
      // A different copy of the data, not edits: the change-stamper must baseline
      // from it, not diff it against the copy it replaced.
      try { if (window.SyncEngine) SyncEngine._rowSigs = null; } catch (e) {}
      this.save(); this.notify();
    }).catch(e => console.warn('Store: IndexedDB read failed', e));
  },

  load() {
    let saved = null;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) saved = JSON.parse(raw);
    } catch (e) {}
    try { this._adoptIDB(saved && saved.savedAt); } catch (e) {}
    // Accept ANY saved state whose shape is recognizable, not just the current
    // version stamp. This used to be `saved._v === 12` exactly, so a store written
    // by any other build — an older machine opening the app for the first time in a
    // while, or a newer build's data after someone reopens an older cached copy —
    // was silently thrown away and replaced with SEED SAMPLE DATA. That is a total
    // local wipe with no warning, and worse: the seed rows are dirty, so after the
    // first pull they merge as local-only records and get pushed to SharePoint,
    // spraying sample properties into everyone else's lists. Every migration below
    // is additive and idempotent, so running them on an older store is safe.
    const usable = saved && saved.data && Array.isArray(saved.data.properties);
    if (usable) {
      this.state = saved.data;
      // An older build's store predates whole collections (contractors, refis,
      // exchanges, spendLog, employees, timeOff, hoas…) and the app dereferences
      // those unguarded — store.hoas.filter(...) on the property page. Safe before
      // only because a non-matching version was replaced wholesale by SEED.
      this.ensureShape(this.state);
      if (saved._v !== 12) {
        console.warn('Store: migrating saved data from v' + saved._v + ' to v12');
        this.save();   // restamp at the current version once migrations below run
      }
      // Lazy migration — offers added after v10; seed sample data exactly once
      if (!this.state.offers) this.state.offers = [];
      if (foldLegacyPropDDFields(this.state)) this.save();
      try { if (remintPoisonIds(this.state)) this.save(); } catch (e) { console.error('remintPoisonIds', e); }
      // Order matters: a same-id pair in spendLog/employees/timeOff is the SAME record
      // (a pull merge landed twice), so collapse those first. Running dedupeIds first
      // re-minted the second copy under a fresh id — a brand-new duplicate that was then
      // pushed, pulled by the other device, and multiplied on every load.
      // Each guarded: a repair that throws must not stop the app from opening.
      try { if (collapseDuplicateRecords(this.state)) this.save(); } catch (e) { console.error('collapseDuplicateRecords', e); }
      try { if (collapseContentDuplicates(this.state)) this.save(); } catch (e) { console.error('collapseContentDuplicates', e); }
      try { if (dedupeIds(this.state)) this.save(); } catch (e) { console.error('dedupeIds', e); }
      if (collapseDuplicateCategories(this.state)) this.save();
      if (clearContradictedTombstones(this.state)) this.save();
      // Versioned: the marker alone was set by an earlier load, so the one-time audit
      // below never ran and the unverifiable records survived. Bumping the flag makes
      // it run exactly once per store on this build.
      if (!this.state._tombAuditV2) {
        // First load of a build that records intent. Every deletion record already in
        // the store was INFERRED by the old list-diff, so none of them can be verified
        // against a user action — and they are authoritative on pull, which means a
        // false one silently strips a row from a restore. Resurrecting a row someone
        // deleted long ago is visible and one click to undo; eating a restored row is
        // neither. So the unverifiable set is discarded once, loudly.
        const stale = this.state._intentSince ? 0 : (this.state.tombstones || []).length;
        if (stale) {
          this.state.tombstones = [];
          try { console.warn('[repair] discarded ' + stale + ' unverifiable deletion record(s) predating intent tracking. A row deleted long ago may reappear once; re-delete it and it will stick.'); } catch (e) {}
        }
        this.state._intentSince = this.state._intentSince || new Date().toISOString();
        this.state._tombAuditV2 = true;
        this.save();
      }
      if (purgeImplausibleTombstones(this.state)) this.save();
      if (dropUnintendedTombstones(this.state)) this.save();
      // Draws used to be identified by position, so two people appending one both
      // made "row 3" and a sync replaced the group wholesale. Give every draw a
      // stable id so they can be merged individually.
      if (stampRowIds(this.state)) this.save();
      if (!this.state._offersSeeded) {
        // Only ever seed into an empty list — this replaces s.offers wholesale,
        // and the flag has been lost across a sync before now.
        if (!this.state.offers.length) seedOffers(this.state);
        this.state._offersSeeded = true; this.save();
      }
      if (!Array.isArray(this.state.statuses) || !this.state.statuses.length) { this.state.statuses = defaultStatuses(); this.save(); }
      if (this.state.lists && !this.state.lists.propertyTypes) {
        this.state.lists.propertyTypes = [
          { id:'pt-wholesale', label:'Wholesale',        archived:false, isDefault:true },
          { id:'pt-flip',      label:'Flip',             archived:false, isDefault:true },
          { id:'pt-rental',    label:'Rental',           archived:false, isDefault:true },
          { id:'pt-1031',      label:'1031',             archived:false, isDefault:true },
          { id:'pt-1031-repl', label:'1031 Replacement', archived:false, isDefault:true },
        ];
        this.save();
      }
    } else {
      this.state = JSON.parse(JSON.stringify(window.SEED));
      this.state.uiState = { selectedPropertyId: null, propertyTab: 'summary' };
      // Seed stage history for each property: a single initial entry
      this.state.properties.forEach(p => {
        p.stageHistory = [{
          from: null, to: p.statusCode,
          at: p.purchaseDate || p.signingDate || p.ddDate || this.state.today,
          note: 'Initial stage (imported from spreadsheet)',
          by: 'import',
        }];
      });

      // Seed 1099 / W-9 tracking fields on contractors
      // Names match the real payees derived from your transaction data
      const PRESET = {
        'Erasto':       { entityType: 'sole_prop', w9OnFile: true, w9Date: '2025-01-08', tin: '***-**-5821', issued2025: true },
        'Elmer':        { entityType: 'llc',       w9OnFile: true, w9Date: '2024-11-20', tin: '**-***6612', issued2025: true },
        'Abraham':      { entityType: 'sole_prop', w9OnFile: false, w9Date: null,        tin: null },
        'Juventino':    { entityType: 'sole_prop', w9OnFile: false, w9Date: null,        tin: null },
        'TNT Staging':  { entityType: 'scorp',     w9OnFile: true, w9Date: '2024-08-15', tin: '**-***9001' },
        'Oscar Perez':  { entityType: 'sole_prop', w9OnFile: true, w9Date: '2025-02-14', tin: '***-**-3201' },
        'Amancio':      { entityType: 'sole_prop', w9OnFile: false, w9Date: null,        tin: null },
        'Walter':       { entityType: 'unknown',   w9OnFile: false, w9Date: null,        tin: null },
        'Jose Lopez':   { entityType: 'llc',       w9OnFile: true, w9Date: '2025-03-02', tin: '**-***1180' },
        'Wilber':       { entityType: 'sole_prop', w9OnFile: false, w9Date: null,        tin: null },
      };
      this.state.contractors.forEach(c => {
        const preset = PRESET[c.name] || {};
        c.entityType = preset.entityType || 'unknown';
        c.w9OnFile = !!preset.w9OnFile;
        c.w9Date = preset.w9Date || null;
        c.tin = preset.tin || '';
        c.mailingAddress = '';
        c.isAttorney = !!preset.isAttorney;
        c.paidByCardOnly = false;
        c.ten99History = preset.issued2025
          ? [{ taxYear: 2025, status: 'issued', issuedDate: '2026-01-22', amountReported: c.ytd }]
          : [];
      });

      // Phase 3 — property schema additions
      const LLCS = ['Atmore Properties LLC', 'Atmore Rentals LLC', 'Atmore 1031 Holdings LLC', 'Atmore Flip Holdings LLC'];
      const CARRIERS = ['State Farm', 'Allstate', 'Travelers', 'NREIG', 'American Modern'];
      this.state.properties.forEach((p, i) => {
        // Coerce numeric type cells back to strings (SheetJS gave us 1031 as a number)
        if (typeof p.type === 'number') p.type = String(p.type);
        const typeStr = String(p.type || '');
        // Vesting LLC — different LLC by property type
        p.vestingLLC = typeStr === 'Rental' || p.statusCode === 'K' ? 'Atmore Rentals LLC'
          : typeStr.includes('1031') ? 'Atmore 1031 Holdings LLC'
          : typeStr === 'Flip' ? 'Atmore Flip Holdings LLC'
          : 'Atmore Properties LLC';
        p.driveUrl = '';
        // Insurance — only for properties we own (past purchase)
        const owned = ['C','D','E','F','G','H','K'].includes(p.statusCode);
        if (owned) {
          const carrierIdx = (i + parseInt(p.id.slice(1))) % CARRIERS.length;
          // Renewal dates spread across the year
          const renewMonth = ((i * 31 + 7) % 12) + 1;
          const renewDay   = ((i * 17 + 3) % 28) + 1;
          p.insurance = {
            carrier: CARRIERS[carrierIdx],
            policyNumber: 'POL-' + (2024 + (i%3)) + '-' + (1000 + i*7),
            premium: 850 + ((i * 91) % 1100),
            renewalDate: `2026-${String(renewMonth).padStart(2,'0')}-${String(renewDay).padStart(2,'0')}`,
            agentName: 'Insurance agent',
            agentPhone: '704-555-0' + (200 + (i%80)),
          };
          // Make a few renewals urgent for demo
          if (i % 11 === 0) p.insurance.renewalDate = '2026-06-14';
          if (i % 13 === 5) p.insurance.renewalDate = '2026-06-05';
        } else {
          p.insurance = null;
        }
        // Loan detail — if there's a purchase loan
        if (p.purchaseLoan && owned) {
          const monthlyRate = 0.0775 / 12;
          const balance = Math.abs(p.purchaseLoan);
          p.loanDetail = {
            loanNumber: (p.loanType || 'LN') + '-' + (2024 + (i%3)) + '-' + (3000 + i*5),
            lender: p.loanType || 'LendingHome',
            monthlyPayment: Math.round(balance * monthlyRate * 100) / 100,
            currentBalance: balance,
            maturityDate: p.purchaseDate ? addMonthsISO(p.purchaseDate, 12) : null,
            escrowedTaxes: false,
            escrowedInsurance: false,
            interestRate: 7.75,
            lenderContact: '',
          };
        } else {
          p.loanDetail = null;
        }
        // Property tax — estimate as 1.1% of purchase price
        if (p.purchasePrice && owned) {
          const annual = Math.round(Math.abs(p.purchasePrice) * 0.011);
          p.taxes = {
            annualAmount: annual,
            dueDate: '2026-09-01',  // Mecklenburg uses Sep 1
            escrowed: false,
            taxId: '055-' + (100 + i*3) + '-' + ((i * 47) % 1000),
          };
        } else {
          p.taxes = null;
        }
      });

      // Leads / showings log — a few for properties on the market
      this.state.leads = [];
      const onMarket = this.state.properties.filter(p => ['F','E'].includes(p.statusCode));
      const LEAD_SAMPLES = [
        { name: 'Sarah Mitchell', phone: '704-555-0412', source: 'Zillow',      status: 'showing-scheduled', notes: 'Wants Saturday 2pm. Family of 4.' },
        { name: 'Marcus Johnson', phone: '980-555-0398', source: 'Realtor.com', status: 'showing-done',      notes: 'Came in too low. $10k below ask.' },
        { name: 'Priya Patel',    phone: '704-555-0277', source: 'Drive-by',    status: 'application-pending', notes: 'Strong app, references back tomorrow.' },
        { name: 'Tony Esposito',  phone: '980-555-0188', source: 'Facebook',    status: 'lost',              notes: 'Picked another property in Pineville.' },
        { name: 'Tasha Robinson', phone: '704-555-0556', source: 'Referral',    status: 'new',               notes: 'Friend of current tenant. Calling Mon.' },
      ];
      onMarket.slice(0, 4).forEach((p, i) => {
        const lead = LEAD_SAMPLES[i % LEAD_SAMPLES.length];
        const lead2 = LEAD_SAMPLES[(i + 2) % LEAD_SAMPLES.length];
        this.state.leads.push({
          id: 'ld' + (i*2+1), propertyId: p.id,
          date: '2026-05-' + (15 + i),
          ...lead,
        });
        if (i % 2 === 0) this.state.leads.push({
          id: 'ld' + (i*2+2), propertyId: p.id,
          date: '2026-05-' + (10 + i),
          ...lead2,
        });
      });

      // Managed lists
      this.state.lists = {
        categories: [
          { id:'c-rental-income',     label:'Rental Income',     kind:'income',  archived:false, isDefault:true },
          { id:'c-refi-cashout',      label:'Refi Cash-Out',      kind:'transfer', archived:false, isDefault:true },
          { id:'c-contractor',        label:'Contractor Payment', kind:'expense', archived:false, isDefault:true },
          { id:'c-supplies',          label:'Job Supplies',       kind:'expense', archived:false, isDefault:true },
          { id:'c-rental-contractor', label:'Rental Contractor Payment', kind:'expense', archived:false, isDefault:true },
          { id:'c-rental-supplies',   label:'Rental Job Supplies', kind:'expense', archived:false, isDefault:true },
          { id:'c-interest',          label:'Interest Payment',   kind:'expense', archived:false, isDefault:true },
          { id:'c-loan',              label:'Loan Repayment',     kind:'expense', archived:false, isDefault:true },
          { id:'c-hoa',               label:'HOA Expense',        kind:'expense', archived:false, isDefault:true },
          { id:'c-utilities',         label:'Utilities',          kind:'expense', archived:false, isDefault:true },
          { id:'c-subscription',      label:'Subscription',       kind:'expense', archived:false, isDefault:true },
          { id:'c-marketing',         label:'Marketing',          kind:'expense', archived:false, isDefault:true },
          { id:'c-insurance',         label:'Insurance',          kind:'expense', archived:false, isDefault:true },
          { id:'c-property-tax',      label:'Property Tax',       kind:'expense', archived:false, isDefault:true },
          { id:'c-security-deposit',  label:'Security Deposit',   kind:null,      archived:false, isDefault:true },
          { id:'c-misc',              label:'Misc',               kind:null,      archived:false, isDefault:true },
          { id:'c-bank-transfer',     label:'Bank Transfer',      kind:'transfer', archived:false, isDefault:true },
          { id:'c-bank-deposit',      label:'Bank Deposit',       kind:'transfer', archived:false, isDefault:true },
          { id:'c-rehab-funds',       label:'Rehab Funds',        kind:'transfer', archived:false, isDefault:true },
          { id:'c-emd-received',      label:'EMD Received',       kind:'transfer', archived:false, isDefault:true },
          { id:'c-emd-paid',          label:'EMD Paid',           kind:'transfer', archived:false, isDefault:true },
          { id:'c-dd-paid',           label:'DD Paid',            kind:'transfer', archived:false, isDefault:true },
          { id:'c-sale-proceeds',     label:'Sale Proceeds',      kind:'transfer', archived:false, isDefault:true },
        ],
        paymentSources: [
          { id:'ps-zelle',        label:'Zelle',         archived:false, isDefault:true },
          { id:'ps-turbotenant',  label:'TurboTenant',   archived:false, isDefault:true },
          { id:'ps-section8',     label:'Section 8',     archived:false, isDefault:true },
          { id:'ps-cash-check',   label:'Cash/Check',    archived:false, isDefault:true },
          { id:'ps-other',        label:'Other',         archived:false, isDefault:true },
        ],
        loanTypes: [
          { id:'lt-lendinghome', label:'LendingHome',   archived:false, isDefault:true },
          { id:'lt-kiavi',       label:'Kiavi',         archived:false, isDefault:true },
          { id:'lt-lima-one',    label:'Lima One',      archived:false, isDefault:true },
          { id:'lt-cmg',         label:'CMG Financial', archived:false, isDefault:true },
          { id:'lt-sba',         label:'SBA',           archived:false, isDefault:true },
          { id:'lt-wholesale',   label:'Wholesale',     archived:false, isDefault:true },
          { id:'lt-cash',        label:'Cash',          archived:false, isDefault:true },
        ],
        vestingLLCs: [
          { id:'vl-properties',   label:'Atmore Properties LLC',     archived:false, isDefault:true },
          { id:'vl-rentals',      label:'Atmore Rentals LLC',        archived:false, isDefault:true },
          { id:'vl-1031',         label:'Atmore 1031 Holdings LLC',  archived:false, isDefault:true },
          { id:'vl-flip',         label:'Atmore Flip Holdings LLC',  archived:false, isDefault:true },
        ],
        propertyTypes: [
          { id:'pt-wholesale', label:'Wholesale',        archived:false, isDefault:true },
          { id:'pt-flip',      label:'Flip',             archived:false, isDefault:true },
          { id:'pt-rental',    label:'Rental',           archived:false, isDefault:true },
          { id:'pt-1031',      label:'1031',             archived:false, isDefault:true },
          { id:'pt-1031-repl', label:'1031 Replacement', archived:false, isDefault:true },
        ],
      };

      // Initialize rent history for active tenants (one entry at move-in)
      this.state.tenants.forEach(t => {
        if (t.rent > 0 && t.moveIn) {
          t.rentHistory = [{ effectiveDate: t.moveIn, amount: t.rent, note: 'Initial lease rate' }];
        } else {
          t.rentHistory = [];
        }
      });

      // Seed Refis on a few K-Rentals
      const kProps = this.state.properties.filter(p => p.statusCode === 'K');
      this.state.refis = [];
      if (kProps[0]) this.state.refis.push({
        id:'rf1', propertyId: kProps[0].id, status: 'closing',
        lender: 'CMG Financial', applicationDate: '2026-04-15',
        appraisalDate: '2026-04-29', appraisedValue: 268000,
        newLoanAmount: 201000, interestRate: 7.45, cashOut: 41800,
        targetClose: '2026-06-02', actualClose: null,
        notes: 'Cash-out for next acquisition.',
      });
      if (kProps[1]) this.state.refis.push({
        id:'rf2', propertyId: kProps[1].id, status: 'appraisalDone',
        lender: 'Kiavi', applicationDate: '2026-05-02',
        appraisalDate: '2026-05-18', appraisedValue: 245000,
        newLoanAmount: 183750, interestRate: 7.65, cashOut: 32400,
        targetClose: '2026-06-18', actualClose: null,
        notes: '',
      });
      if (kProps[2]) this.state.refis.push({
        id:'rf3', propertyId: kProps[2].id, status: 'appraisalScheduled',
        lender: 'Lima One', applicationDate: '2026-05-12',
        appraisalDate: '2026-05-31', appraisedValue: null,
        newLoanAmount: null, interestRate: null, cashOut: null,
        targetClose: '2026-06-24', actualClose: null,
        notes: '',
      });
      if (kProps[3]) this.state.refis.push({
        id:'rf4', propertyId: kProps[3].id, status: 'applied',
        lender: 'CMG Financial', applicationDate: '2026-05-20',
        appraisalDate: null, appraisedValue: null,
        newLoanAmount: null, interestRate: null, cashOut: null,
        targetClose: '2026-07-10', actualClose: null,
        notes: 'Waiting on insurance docs.',
      });

      // Seed 1031 exchanges using H-Pending properties as candidates
      const hProps = this.state.properties.filter(p => p.statusCode === 'H' || p.type === '1031 Replacement' || p.type === '1031');
      const eProps = this.state.properties.filter(p => p.type === '1031 Replacement' || p.type === '1031');
      this.state.exchanges = [
        {
          id: 'ex1',
          relinquishedAddress: '6407 Windsor Gate Ln',
          relinquishedCity: 'Charlotte, NC',
          relinquishedSoldDate: '2026-04-14',
          relinquishedSalePrice: 179900,
          relinquishedClosingCosts: 10770,
          qiFee: 1150,
          exchangeFunds: 167980,
          fundsDeployed: 0,
          qi: '1031 Exchange Place',
          qiContact: 'maria@1031xchplace.example',
          status: 'active',
          identifiedPropIds: eProps.slice(0,2).map(p => p.id),
          closedPropIds: [],
          notes: 'Two replacements identified. Need one more by 45-day to use 3-property rule.',
        },
        {
          id: 'ex2',
          relinquishedAddress: '1612 Sharon Rd W #67',
          relinquishedCity: 'Charlotte, NC',
          relinquishedSoldDate: '2026-03-22',
          relinquishedSalePrice: 195000,
          relinquishedClosingCosts: 11680,
          qiFee: 1200,
          exchangeFunds: 182120,
          fundsDeployed: 61500,
          draws: [
            { propId: eProps.slice(2,3).map(p => p.id)[0], amount: 61500, date: '2026-04-30', note: 'closed — balance from new loan' },
          ],
          qi: '1031 Exchange Place',
          qiContact: 'maria@1031xchplace.example',
          status: 'active',
          identifiedPropIds: eProps.slice(2,4).map(p => p.id),
          closedPropIds: eProps.slice(2,3).map(p => p.id),
          notes: 'One replacement closed (6131 Coach Hill). Second under contract.',
        },
        {
          id: 'ex3',
          relinquishedAddress: '2914 Sandgate Dr',
          relinquishedCity: 'Charlotte, NC',
          relinquishedSoldDate: '2025-11-08',
          relinquishedSalePrice: 220000,
          relinquishedClosingCosts: 13140,
          qiFee: 1100,
          exchangeFunds: 205760,
          fundsDeployed: 205760,
          qi: '1031 Exchange Place',
          qiContact: 'maria@1031xchplace.example',
          status: 'closed',
          identifiedPropIds: [],
          closedPropIds: [],
          notes: 'Successfully completed.',
        },
      ];

      seedOffers(this.state);
      this.state._offersSeeded = true;
      this.state.statuses = defaultStatuses();

      // ── CLEAN START (v11) ─────────────────────────────────────────────
      // Per request: wipe all imported demo deals and start fresh. Tremaine Ct
      // is seeded as the one fully-worked example using its real HUD numbers,
      // structured the new way (DD fees + EMD captured, loan payoff kept out
      // of profit). Roll out the rest by entering each deal through the app.
      this.state.properties = [ CLEAN_START_TREMAINE() ];
      this.state.tenants = [];
      this.state.transactions = [];
      this.state.offers = [];
      this.state.leads = [];
      this.state.rentLedger = [];
      this.state.refis = [];
      this.state.exchanges = [];
      this.state.hoas = [];
      this.state.contractors = [];
      this.state.uiState = { selectedPropertyId: null, propertyTab: 'summary' };

      // A clean start is locally authoritative. Pause auto-sync so the stale
      // Google Sheet (old deals, missing the new columns) can't overwrite this
      // fresh data. The user re-enables sync after running migrate() + pushing.
      try {
        const SK = 'atmore-sync-config-v1';
        const cfg = JSON.parse(localStorage.getItem(SK) || '{}');
        if (cfg && cfg.url) { cfg.autoSync = false; localStorage.setItem(SK, JSON.stringify(cfg)); }
      } catch (e) {}

      this.save();
    }

    // Advance the app clock forward to the real current date (never backward), so rent
    // posts, deadlines, and the rent roll reflect the present rather than a frozen seed date.
    try {
      const realToday = new Date().toISOString().slice(0, 10);
      if (this.state.today && realToday > this.state.today) {
        this.state.today = realToday;
        this.save();
      }
    } catch (e) {}

    // AFTER the clock advance above: the heal classifies a row by comparing its month
    // against today, and running it earlier (where the other repair passes sit) meant
    // state.today was not populated yet — every healed row fell to 'upcoming', so a
    // months-old unpaid charge never reached the Late filter used to find non-payers.
    if (healRentStatuses(this.state)) this.save();
    if (healBoolFlags(this.state)) this.save();
    if (healReducedFlags(this.state)) this.save();
    if (dropBlankTransactions(this.state)) this.save();

    // Ensure newer top-level collections exist on older saved states.
    if (!Array.isArray(this.state.webAccounts)) { this.state.webAccounts = []; this.save(); }
    if (!Array.isArray(this.state.spendLog)) { this.state.spendLog = []; this.save(); }
    // Seed the roster ONCE. Re-seeding on a synced device re-creates ids that a
    // delete elsewhere may still be circulating, so the two machines fight over
    // the same four people. The flag survives a pull (see deserializeFromSheet).
    if (!Array.isArray(this.state.employees)) {
      this.state.employees = this.state._employeesSeeded ? [] : defaultEmployees();
      this.state._employeesSeeded = true;
      this.save();
    } else if (!this.state._employeesSeeded) { this.state._employeesSeeded = true; this.save(); }
    if (!Array.isArray(this.state.timeOff)) { this.state.timeOff = []; this.save(); }
    if (!Array.isArray(this.state.maintenance)) { this.state.maintenance = []; this.save(); }
    if (!Array.isArray(this.state.reminders)) {
      // First run with reminders: pre-load a recurring quarterly inspection for each
      // active rental so the cadence is set up out of the box. Due dates are staggered.
      const rentals = (this.state.properties || []).filter(p => p.statusCode === 'K' || p.statusCode === 'D');
      const base = this.state.today || '2026-01-01';
      this.state.reminders = rentals.map((p, i) => ({
        id: 'rm' + (i + 1),
        propertyId: p.id,
        title: 'Quarterly inspection',
        dueDate: addMonthsISO(base, 1) ? new Date(new Date(base + 'T12:00:00').getTime() + (i % 12) * 7 * 86400000).toISOString().slice(0, 10) : base,
        recurrence: 'quarterly',
        lastDone: null,
        done: false,
        notes: 'Walk the unit, photograph condition, check smoke/CO detectors and HVAC filter.',
      }));
      this.save();
    }

    // Backfill task fields added after reminders shipped (priority + checklist), so
    // every task carries a consistent shape. Idempotent: only writes if something's missing.
    if (Array.isArray(this.state.reminders)) {
      let touched = false;
      this.state.reminders.forEach(r => {
        if (r.priority == null) { r.priority = 'normal'; touched = true; }
        if (!Array.isArray(r.checklist)) { r.checklist = []; touched = true; }
      });
      if (touched) this.save();
    }

    // Security deposits are refundable liabilities, not income — make sure the
    // category exists on older saved states so deposits can be tagged as such.
    if (this.state.lists && Array.isArray(this.state.lists.categories)) {
      const ensureCat = (id, label, kind) => {
        if (!this.state.lists.categories.some(c => (c.label || '').toLowerCase() === label.toLowerCase())) {
          this.state.lists.categories.push({ id, label, kind, archived: false, isDefault: true });
          this.save();
        }
      };
      ensureCat('c-security-deposit', 'Security Deposit', null);
      // Tenancy-phase repair categories (vs renovation-phase Contractor Payment / Job Supplies)
      ensureCat('c-rental-contractor', 'Rental Contractor Payment', 'expense');
      ensureCat('c-rental-supplies', 'Rental Job Supplies', 'expense');
    }

    // several charges for the same tenant+month, plus a mix of "2026-01" and
    // "2026-01-01" month formats that the dedup logic couldn't see as equal — so the
    // same charge rendered over and over on the property ledger. Normalize months to
    // YYYY-MM and collapse to one row per tenant+month, keeping the most settled row
    // (paid / linked wins). Idempotent: a clean ledger is left untouched (no re-save).
    if (dedupeRentLedger(this.state)) this.save();

    // A split transaction must not coexist with standalone copies of its own slices
    // (an earlier split/import flow materialized per-property transactions AND kept
    // the parent's splits — double-counting the same money). Drop the standalone dupes.
    if (dedupeSplitMaterializations(this.state)) this.save();

    // Applies to BOTH branches above, including a fresh install: window.SEED
    // defines only 9 of the 21 guaranteed collections, and the seeding below it
    // never assigns tombstones, autoTagRules or completedEvents. Those happen to be
    // guarded at their call sites today, so nothing crashes — but the invariant has
    // to hold unconditionally, or the next collection added without a call-site
    // guard becomes another crash-on-open.
    this.ensureShape(this.state);
  },

  // Save hooks, replacing the monkey-patching that two engines used to fight over.
  // Both the Sheets engine and the SharePoint engine wrapped Store.save behind ONE
  // shared __syncHooked boolean, so whichever installed first silently blocked the
  // other — and sync.jsx installs at boot, before its own "is a Sheet configured?"
  // check. The result was that SharePoint's own change handler never ran, so an
  // edit never scheduled a SharePoint push. A registry lets every engine listen.
  _preSave: new Map(),    // run BEFORE serialization (row stamping needs this)
  _postSave: new Map(),   // run AFTER the write landed (schedule pushes)
  onPreSave(name, fn) { this._preSave.set(name, fn); },
  onPostSave(name, fn) { this._postSave.set(name, fn); },
  offPostSave(name) { this._postSave.delete(name); },
  _runHooks(map) {
    map.forEach(fn => { try { fn(); } catch (e) { console.error('save hook failed', e); } });
  },

  save() {
    BC('save:preSave-hooks');
    this._runHooks(this._preSave);
    BC('save:stampRowIds');
    try {
      stampRowIds(this.state);
      BC('save:stringify+setItem');
      const json = JSON.stringify({ _v:12, savedAt: Date.now(), data: this.state });
      this._idbWrite(json);
      localStorage.setItem(STORAGE_KEY, json);
      this._lsFull = false;
      this._saveFailed = false;
      BC('save:postSave-hooks');
      this._runHooks(this._postSave);
      BC('save:done');
    } catch (e) {
      // localStorage refused (quota). If the IndexedDB write is landing, the change IS
      // saved on this computer — no alarm, just a one-time note. Only when IDB is also
      // failing is the tab genuinely the only copy.
      if (!this._lsFull) { this._lsFull = true; console.warn('Store: localStorage full (' + (e && e.name) + ') — relying on IndexedDB for local saves'); }
      // The IDB write is in flight; it decides whether this is a problem (see _idbWrite).
      if (this._idbOk !== false) { this._runHooks(this._postSave); return; }
      // A failed local save used to be a console.warn nobody sees. The app keeps
      // looking normal, so you keep working — and a reload silently loses
      // everything since the last write that DID land. Quota exhaustion is the
      // usual cause, so reclaim the caches that are rebuildable and retry — but
      // ONCE per failure episode: those caches are rewritten from memory moments
      // later, so repeating it just destroys the activity log the user is told to
      // consult, for no lasting space.
      let recovered = false;
      if (!this._saveFailed) {
        try {
          ['sp_activity', 'sp_conflicts', 'sp_restore_log'].forEach(k => { try { localStorage.removeItem(k); } catch (e2) {} });
          // Drop the in-memory copies too, or the next logLine/_saveConflicts
          // writes them straight back and the reclaim was worthless.
          try { if (window.SPSync) { SPSync._log = []; SPSync._conflicts = {}; } } catch (e2) {}
          localStorage.setItem(STORAGE_KEY, JSON.stringify({ _v:12, data: this.state }));
          recovered = true;
          this._runHooks(this._postSave);
        } catch (e2) {}
      }
      // Still failing: say so ONCE, plainly, and keep the warning up. The status
      // gate in SyncEngine._set makes this state authoritative so nothing can
      // quietly replace it with "Saving…".
      if (!recovered && !this._saveFailed) {
        this._saveFailed = true;
        console.error('persist failed', e);
        try {
          if (window.SyncEngine) SyncEngine._set('local-broken', 'This computer can\u2019t save locally — its browser storage is full. Recent changes live only in this tab: keep it open until they reach SharePoint.');
        } catch (e2) {}
        try {
          alert('Atmore Operations can\u2019t save to this computer (' + ((e && e.name) || 'storage error') + ').\n\nYour recent changes are still in this tab and will go up to SharePoint, but do NOT close this tab until the status bar says everything is saved.');
        } catch (e2) {}
      }
      // Even when the local write failed, the change must still be scheduled for
      // SharePoint — the warning above promises exactly that, and the in-memory
      // state is now the only copy. Guarded so a recovered save doesn't run twice.
      if (!recovered) this._runHooks(this._postSave);
    }
  },

  _idbOk: null,   // null = not yet proven, true = working, false = failed
  _idbWrite(json) {
    this._idbPut(STORAGE_KEY, json).then(() => {
      this._idbOk = true;
      // localStorage was full but IDB took it: clear the scary state if it was raised
      // before IDB proved itself.
      if (this._saveFailed) { this._saveFailed = false; try { if (window.SyncEngine) SyncEngine._set('idle', 'Saved on this computer'); } catch (e) {} }
    }).catch(e => {
      this._idbOk = false; console.warn('Store: IndexedDB write failed', e);
      if (this._lsFull && !this._saveFailed) {
        this._saveFailed = true;
        try { alert('Atmore Operations can\u2019t save to this computer (storage full and IndexedDB failed).\n\nYour recent changes are still in this tab and will go up to SharePoint, but do NOT close this tab until the status bar says everything is saved.'); } catch (e2) {}
      }
    });
  },

  notify() {
    this.subs.forEach(fn => fn());
  },

  // Refusals the user can see. A mutator that declines to write — missing required
  // field, duplicate name, no such record — used to just `return`: the dialog closed,
  // nothing was saved, and nothing said so. That is the whole "it doesn't save and
  // never gives an error" class of bug. warn() surfaces it and returns false so
  // callers can `return Store.warn(...)` in one line.
  warnings: [],
  warn(msg) {
    if (!msg) return false;
    const w = { id: 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), msg: String(msg) };
    this.warnings = [...this.warnings, w].slice(-4);
    // Deferred: warn() is often called from inside update(), and notifying
    // mid-mutation re-renders against half-applied state.
    setTimeout(() => this.notify(), 0);
    return false;
  },
  clearWarning(id) {
    this.warnings = this.warnings.filter(w => w.id !== id);
    this.notify();
  },

  update(mutator) {
    BC('update:mutator');
    this._mutatedSinceLoad = true;
    mutator(this.state);
    BC('update:save');
    this.save();
    BC('update:notify');
    this.notify();
    BC('update:done');
  },

  reset() {
    localStorage.removeItem(STORAGE_KEY);
    this._idbDel(STORAGE_KEY);
    this.load();
    this.notify();
  },

  blank() {
    // Start with an empty workspace — keep the schema-required shapes, no real data
    const seed = JSON.parse(JSON.stringify(window.SEED));
    this.state = {
      _v: 6,
      today: seed.today,
      properties: [],
      tenants: [],
      rentLedger: [],
      transactions: [],
      hoas: [],
      contractors: [],
      refis: [],
      exchanges: [],
      leads: [],
      offers: [],
      spendLog: [],
      employees: defaultEmployees(),
      timeOff: [],
      _employeesSeeded: true,
      _offersSeeded: true,
      statuses: defaultStatuses(),
      completedEvents: {},       // calendar events marked done (keyed)
      accounts: seed.accounts,   // keep account list, it's structural
      team: seed.team,           // keep team list
      lists: {                   // keep the managed lists w/ defaults
        categories: [
          { id:'c-rental-income', label:'Rental Income', kind:'income', archived:false, isDefault:true },
          { id:'c-contractor',    label:'Contractor Payment', kind:'expense', archived:false, isDefault:true },
          { id:'c-supplies',      label:'Job Supplies',   kind:'expense', archived:false, isDefault:true },
          { id:'c-rental-contractor', label:'Rental Contractor Payment', kind:'expense', archived:false, isDefault:true },
          { id:'c-rental-supplies',   label:'Rental Job Supplies', kind:'expense', archived:false, isDefault:true },
          { id:'c-interest',      label:'Interest Payment', kind:'expense', archived:false, isDefault:true },
          { id:'c-hoa',           label:'HOA Expense',    kind:'expense', archived:false, isDefault:true },
          { id:'c-utilities',     label:'Utilities',      kind:'expense', archived:false, isDefault:true },
          { id:'c-insurance',     label:'Insurance',      kind:'expense', archived:false, isDefault:true },
          { id:'c-property-tax',  label:'Property Tax',   kind:'expense', archived:false, isDefault:true },
          { id:'c-misc',          label:'Misc',           kind:null,      archived:false, isDefault:true },
        ],
        paymentSources: [
          { id:'ps-zelle',       label:'Zelle',       archived:false, isDefault:true },
          { id:'ps-turbotenant', label:'TurboTenant', archived:false, isDefault:true },
          { id:'ps-section8',    label:'Section 8',   archived:false, isDefault:true },
          { id:'ps-cash-check',  label:'Cash/Check',  archived:false, isDefault:true },
        ],
        loanTypes: [
          { id:'lt-lendinghome', label:'LendingHome', archived:false, isDefault:true },
          { id:'lt-cash',        label:'Cash',        archived:false, isDefault:true },
        ],
        propertyTypes: [
          { id:'pt-wholesale', label:'Wholesale',        archived:false, isDefault:true },
          { id:'pt-flip',      label:'Flip',             archived:false, isDefault:true },
          { id:'pt-rental',    label:'Rental',           archived:false, isDefault:true },
          { id:'pt-1031',      label:'1031',             archived:false, isDefault:true },
          { id:'pt-1031-repl', label:'1031 Replacement', archived:false, isDefault:true },
        ],
      },
      uiState: { selectedPropertyId: null, propertyTab: 'summary' },
    };
    // The literal above defines its collections by hand, so it drifts the moment a
    // new one is added — the same duplication that caused the crash-on-open bugs.
    // Route it through the single guarantee instead of trusting the literal.
    this.ensureShape(this.state);
    this.save();
    this.notify();
  },
};

Store.load();

function useStore() {
  const [, setN] = React.useState(0);
  React.useEffect(() => {
    const fn = () => setN(n => n + 1);
    Store.subs.add(fn);
    return () => Store.subs.delete(fn);
  }, []);
  return Store.state;
}

// ────────── Selectors / helpers ──────────

const TODAY = () => Store.state?.today || '2026-05-27';

function getProperty(id) {
  return Store.state.properties.find(p => p.id === id);
}
function getPropertyByAddr(addr) {
  if (!addr) return null;
  const a = addr.toLowerCase().trim();
  // Guarded: a property row synced without an address used to throw here, and this
  // helper is called from tagging, reports and the rental P&L on every render.
  return Store.state.properties.find(p => String(p.address || '').toLowerCase().trim() === a)
    || Store.state.properties.find(p => String(p.address || '').toLowerCase().includes(a.split(',')[0]));
}
function getTenant(id) { return Store.state.tenants.find(t => t.id === id); }
function getTenantsForProperty(propId) {
  return Store.state.tenants.filter(t => t.propertyId === propId);
}
function getActiveTenants() {
  return Store.state.tenants.filter(t => t.status === 'active' && t.rent > 0);
}
function getLedgerForMonth(month) {
  return Store.state.rentLedger.filter(r => r.month === month);
}
// Materialize missing rent charges for a month so active tenants always appear on
// the rent roll (e.g. after a fresh start, a new tenant, or the month rolling over).
// Idempotent: only writes when something is actually missing, so it's safe to call on render.
function ensureLedgerForMonth(month) {
  const s = Store.state;
  if (!month) return;
  const active = (s.tenants || []).filter(t => t.status === 'active' && (t.rent || 0) > 0);
  const have = new Set((s.rentLedger || []).filter(r => r.month === month).map(r => r.tenantId));
  const missing = active.filter(t => {
    if (have.has(t.id)) return false;
    if (t.moveIn && t.moveIn.slice(0, 7) > month) return false;       // not moved in yet
    // Stop charging only once a tenant has ACTUALLY moved out. Key off moveOut
    // (set by moveOutTenant when the lease is retired), NOT leaseEnd: a tenant
    // who is still status:'active' past their lease-end date is a holdover /
    // month-to-month renter and continues to owe rent. Using leaseEnd here
    // silently dropped month-to-month tenants from the rent roll.
    if (t.moveOut && t.moveOut.slice(0, 7) < month) return false;     // moved out before this month
    return true;
  });
  // Heal: a tenant who moved in during this very month shouldn't read as "vacate-due"/"late"
  // on a still-unpaid charge — that's an artifact, not a real notice. Downgrade to "Due".
  // Only for the month actually in progress. reconcileRentAcrossMonths() calls this
  // for every month a rent transaction touches, including long-past ones, and a fully
  // elapsed unpaid month IS late however recently the tenant moved in — without the
  // current-month bound this downgrade fought the load-time heal and rewrote the row
  // (and pushed a sync change) on every render.
  const toHeal = (month === String(s.today || '').slice(0, 7) ? (s.rentLedger || []) : []).filter(r =>
    r.month === month && (r.paid || 0) === 0 && (r.status === 'vacate-due' || r.status === 'late') &&
    (() => { const t = (s.tenants || []).find(x => x.id === r.tenantId); return t && t.moveIn && t.moveIn.slice(0, 7) === month; })()
  );
  if (missing.length === 0 && toHeal.length === 0) return;
  Store.update(st => {
    const curMonth = st.today.slice(0, 7);
    st.rentLedger.forEach(r => {
      if (toHeal.some(h => h.id === r.id)) r.status = 'upcoming';
    });
    missing.forEach(t => {
      const status = rentStatusFor(month, st.today);
      st.rentLedger.push({
        // Device-tagged (see commitImportRows). This backfill runs automatically on
        // every machine, so an untagged counter collides across devices by design.
        id: nextId(st.rentLedger, 'r', 1), tenantId: t.id, propertyId: t.propertyId,
        // A move-in (or move-out) part way through the month is charged for the days lived there.
        month, ...prorationCharge(t, month), paid: 0, paidOn: null,
        source: t.source, status, linkedTxId: null,
      });
    });
  });
}
function getLedgerForTenant(tenantId) {
  // Defensive dedupe at read time: collapse any rows that share a month (normalized to
  // YYYY-MM) so a tenant's ledger never shows the same charge twice, even if the stored
  // data re-bloats from a Sheet pull before the load-time migration re-runs.
  const rows = Store.state.rentLedger.filter(r => r.tenantId === tenantId);
  const byMonth = new Map();
  for (const r of rows) {
    const month = (r.month || '').slice(0, 7);
    const cur = byMonth.get(month);
    if (!cur || (r.paid || 0) > (cur.paid || 0)) byMonth.set(month, r);
  }
  return [...byMonth.values()].sort((a, b) => (a.month || '').localeCompare(b.month || ''));
}

// Collapse duplicate rent-ledger rows in place. Normalizes every month to YYYY-MM and
// keeps a single row per tenant+month, merging so paid/linked data survives. Returns
// true if anything changed (so callers can decide whether to persist).
function dedupeRentLedger(state) {
  const led = state && state.rentLedger;
  if (!Array.isArray(led) || led.length === 0) return false;
  const byKey = new Map();
  let changed = false;
  for (const r of led) {
    const month = (r.month || '').slice(0, 7);
    if (r.month !== month) { r.month = month; changed = true; }
    const key = r.tenantId + '|' + month;
    const cur = byKey.get(key);
    if (!cur) { byKey.set(key, r); continue; }
    changed = true;
    // Merge the duplicate into the row we keep; prefer the one carrying a real payment.
    const keep = (cur.paid || 0) >= (r.paid || 0) ? cur : r;
    keep.paid = Math.max(cur.paid || 0, r.paid || 0);
    keep.linkedTxId = cur.linkedTxId || r.linkedTxId || null;
    keep.paidOn = cur.paidOn || r.paidOn || null;
    keep.lateFeeWaived = cur.lateFeeWaived || r.lateFeeWaived || false;
    if ((keep.paid || 0) > 0 && keep.status !== 'paid' && keep.status !== 'partial') {
      keep.status = keep.paid >= keep.charge ? 'paid' : 'partial';
    }
    byKey.set(key, keep);
  }
  if (byKey.size !== led.length) changed = true;
  if (changed) state.rentLedger = [...byKey.values()];
  return changed;
}
// Remove standalone transactions that duplicate a slice of a split parent
// (same date + description + amount + property tag). Returns true if changed.
function dedupeSplitMaterializations(state) {
  const txs = state.transactions || [];
  const sliceKeys = new Set();
  txs.forEach(p => {
    if (!p.splits || !p.splits.length) return;
    p.splits.forEach(sp => sliceKeys.add([p.date || '', (p.desc || '').trim().toLowerCase(), sp.amount, (sp.project || '').trim().toLowerCase()].join('|')));
  });
  if (!sliceKeys.size) return false;
  const before = txs.length;
  state.transactions = txs.filter(t => {
    if (t.splits && t.splits.length) return true;
    const k = [t.date || '', (t.desc || '').trim().toLowerCase(), t.amount, (t.project || '').trim().toLowerCase()].join('|');
    return !sliceKeys.has(k);
  });
  return state.transactions.length !== before;
}
window.dedupeSplitMaterializations = dedupeSplitMaterializations;

function getTxForProperty(propId) {
  const prop = getProperty(propId);
  if (!prop) return [];
  const addrLower = String(prop.address || '').toLowerCase();
  const addrShort = addrLower.split(',')[0].replace(/\s*#\w+\s*$/,'').trim();
  return Store.state.transactions.filter(t => {
    if (!t.project) return false;
    const pl = t.project.toLowerCase().trim();
    return pl === addrLower || pl.includes(addrShort) || addrLower.includes(pl);
  });
}
function untaggedTransactions() {
  return Store.state.transactions.filter(t => !t.category || !t.project);
}

// ── Property-tag reconciliation ──
// A project tag is "known" if it's blank, a sentinel (multiple / extract / tenant:),
// an overhead bucket, or exactly matches a property address (case-insensitive).
function isKnownProjectTag(v) {
  const pl = (v || '').toLowerCase().trim();
  if (!pl) return true;
  if (pl === 'multiple' || pl.startsWith('extract') || pl.startsWith('tenant:')) return true;
  if (OVERHEAD_PROJECTS.some(o => o.toLowerCase() === pl)) return true;
  return Store.state.properties.some(p => (p.address || '').toLowerCase().trim() === pl);
}
// Best-guess property for an unrecognized tag: exact prefix, else street number +
// start of street name ("9223 Pebble Creek" → 9223 Pebble Creek Way).
function suggestPropertyForTag(v) {
  const pl = (v || '').toLowerCase().trim();
  if (!pl) return null;
  const props = Store.state.properties;
  let hit = props.find(p => (p.address || '').toLowerCase().trim() === pl);
  if (hit) return hit;
  hit = props.find(p => (p.address || '').toLowerCase().startsWith(pl));
  if (hit) return hit;
  const [num, ...words] = pl.split(/\s+/);
  if (num && words.length) {
    const stem = words[0].slice(0, 4);
    hit = props.find(p => {
      const parts = (p.address || '').toLowerCase().split(/\s+/);
      return parts[0] === num && parts[1] && parts[1].startsWith(stem);
    });
    if (hit) return hit;
    // Wrong/typo'd street number: if the street NAME uniquely matches one
    // property, suggest it anyway ("9233 Pebble Creek" → 9223 Pebble Creek Way).
    if (stem.length >= 4) {
      const nameHits = props.filter(p => {
        const parts = (p.address || '').toLowerCase().split(/\s+/);
        return parts[1] && parts[1].startsWith(stem);
      });
      if (nameHits.length === 1) return nameHits[0];
    }
  }
  return null;
}
// Every distinct unrecognized property tag in use (direct or split slice), with
// usage count + suggested real property. Sorted by usage. Uses a Set of known
// tags (O(1) per check) and caches the result until transactions/properties change.
let _unkCache = null;
function unknownProjectTags() {
  const s = Store.state;
  if (_unkCache && _unkCache.tx === s.transactions && _unkCache.props === s.properties) return _unkCache.result;
  const known = new Set(['multiple', ...OVERHEAD_PROJECTS.map(o => o.toLowerCase())]);
  s.properties.forEach(p => known.add((p.address || '').toLowerCase().trim()));
  const isKnown = v => {
    const pl = (v || '').toLowerCase().trim();
    return !pl || known.has(pl) || pl.startsWith('extract') || pl.startsWith('tenant:');
  };
  const counts = new Map();
  for (const t of s.transactions) {
    if (t.project && !isKnown(t.project)) counts.set(t.project, (counts.get(t.project) || 0) + 1);
    if (t.splits) for (const sp of t.splits) {
      if (sp.project && !isKnown(sp.project)) counts.set(sp.project, (counts.get(sp.project) || 0) + 1);
    }
  }
  const result = [...counts.entries()]
    .map(([value, count]) => ({ value, count, suggestion: suggestPropertyForTag(value) }))
    .sort((a, b) => b.count - a.count);
  _unkCache = { tx: s.transactions, props: s.properties, result };
  return result;
}
// Rewrite every use of an unrecognized tag (direct + splits) to `to`. '' clears it.
function remapProjectTag(from, to) {
  Store.update(s => {
    s.transactions = s.transactions.map(t => {
      let changed = false;
      const nt = { ...t };
      if (nt.project === from) { nt.project = to; changed = true; }
      if (nt.splits && nt.splits.some(sp => sp.project === from)) {
        nt.splits = nt.splits.map(sp => sp.project === from ? { ...sp, project: to } : sp);
        changed = true;
      }
      return changed ? nt : t;
    });
  });
}
Object.assign(window, { isKnownProjectTag, suggestPropertyForTag, unknownProjectTags, remapProjectTag });
function getCurrentMonth() { return TODAY().slice(0,7); }

// ────────── Checks & balances (reconciliation + data integrity) ──────────
// Categories that represent rehab spend (matches contractor + supplies tagging).
// Renovation-phase spend — NOT counted as tenancy repairs on the rent roll.
const REHAB_CATS = ['Contractor Payment', 'Job Supplies'];
// Tenancy-phase repair spend — what "Repairs /mo" on the rent roll counts.
const RENTAL_REPAIR_CATS = ['Rental Contractor Payment', 'Rental Job Supplies'];
window.RENTAL_REPAIR_CATS = RENTAL_REPAIR_CATS;
// Non-property "project" buckets a transaction can be tagged to (overhead that
// isn't tied to a specific address). Valid everywhere a property tag is, but
// never treated as a real property (so they don't show on the Properties tab
// or get flagged as orphaned transactions).
const OVERHEAD_PROJECTS = ['Office', 'Rentals (general)'];
// Suggested P&L bucket from property + category. NOT applied automatically anywhere:
// imported rows stay Unassigned until the user files them (their call — inference was
// mis-filing rows). Kept as a helper for suggestion UI only.
function bucketFor(project, category) {
  const p = String(project || '').toLowerCase().trim();
  const c = String(category || '').trim();
  if (/^rental/i.test(c)) return 'Rentals';            // Rental Payout, Rental Job Supplies, ...
  if (p === 'rentals (general)') return 'Rentals';
  if (p === 'office') return 'Office';
  if (!p || p === 'multiple' || p.startsWith('tenant:') || p === 'extract') return '';
  const prop = getPropertyByAddr(project);
  if (!prop) return '';
  let rentalLane = [];
  try { rentalLane = getStatuses().filter(s => s.lane === 'rental').map(s => s.code); } catch (e) {}
  return (prop.type === 'Rental' || rentalLane.includes(prop.statusCode)) ? 'Rentals' : 'Properties';
}
window.bucketFor = bucketFor;
const ARCHIVED_CODES = ['I', 'J'];
function isArchived(p) { return ARCHIVED_CODES.includes(p.statusCode); }

// Sum of expense transactions (incl. splits) tagged to a property's address
// whose category counts as rehab spend. Returns a positive dollar figure.
function taggedRehabForProperty(p) {
  const addr = (p.address || '').toLowerCase().trim();
  if (!addr) return 0;
  let total = 0;
  for (const t of Store.state.transactions) {
    if (t.splits && t.splits.length) {
      for (const sp of t.splits) {
        if ((sp.project || '').toLowerCase().trim() === addr && REHAB_CATS.includes(sp.category)) {
          total += Math.abs(sp.amount || 0);
        }
      }
    } else if ((t.project || '').toLowerCase().trim() === addr && REHAB_CATS.includes(t.category)) {
      total += Math.abs(t.amount || 0);
    }
  }
  return Math.round(total);
}

// Cross-screen "review the flagged items" handoff. An integrity row stashes its
// problem-record ids here, navigates to the target screen, and that screen pops
// the focus on mount to pre-filter itself. Type-matched so stale focus can't leak.
let PENDING_FOCUS = null;
function focusIssue(issue) {
  PENDING_FOCUS = (issue && issue.focus && issue.focus.ids && issue.focus.ids.length)
    ? { type: issue.focus.type, ids: issue.focus.ids.slice(), label: issue.title, checkId: issue.id }
    : null;
  if (typeof window !== 'undefined' && window.nav) window.nav(issue.route);
  else window.location.hash = issue.route;
}
function takeFocus(type) {
  if (PENDING_FOCUS && PENDING_FOCUS.type === type) {
    const f = PENDING_FOCUS;
    PENDING_FOCUS = null;
    return f;
  }
  return null;
}
// Of the records originally flagged, which still fail the same check right now?
// Re-runs the check live so corrected items fall out of a focused review list.
function liveFocusIds(focus) {
  if (!focus || !focus.ids) return [];
  // A plain list (not tied to an integrity check, e.g. "these deposits" from the
  // Rent Roll) has nothing to re-run: show exactly the records that were passed.
  if (!focus.checkId) return focus.ids.slice();
  const check = buildIntegrityChecks().find(c => c.id === focus.checkId);
  if (!check || !check.focus) return [];
  const stillFailing = new Set(check.focus.ids);
  return focus.ids.filter(id => stillFailing.has(id));
}

// Run every check and return a flat list of issue groups, each:
// { id, severity:'high'|'med'|'low', title, detail, items:[string], route, action }
// Severity: high = likely error / compliance risk; med = reconciliation gap; low = FYI.
function buildIntegrityChecks() {
  const s = Store.state;
  const out = [];
  const props = s.properties.filter(p => !isArchived(p));
  const REHAB_TOL = 100; // ignore sub-$100 drift

  // 1. Rehab spent understated vs. tagged transactions (soft reconciliation)
  const understated = [];
  for (const p of props) {
    const tagged = taggedRehabForProperty(p);
    const spent = p.rehab || 0;
    if (tagged > 0 && tagged - spent > REHAB_TOL) {
      understated.push({ p, tagged, spent });
    }
  }
  if (understated.length) {
    const uAddrs = understated.map(u => (u.p.address || '').toLowerCase().trim());
    const uTxIds = s.transactions.filter(t => {
      if (t.splits && t.splits.length) return t.splits.some(sp => uAddrs.includes((sp.project||'').toLowerCase().trim()) && REHAB_CATS.includes(sp.category));
      return uAddrs.includes((t.project||'').toLowerCase().trim()) && REHAB_CATS.includes(t.category);
    }).map(t => t.id);
    out.push({
      id: 'rehab-understated', severity: 'med',
      title: `${understated.length} propert${understated.length===1?'y has':'ies have'} rehab spend not reflected on the P&L`,
      detail: 'Transactions are tagged as rehab spend but “Rehab spent” is lower. Rehab spent is sheet-driven, so this is a heads-up, not necessarily an error.',
      items: understated.map(u => `${u.p.address} — ${fmtMoney(u.spent)} recorded vs ${fmtMoney(u.tagged)} tagged (${fmtMoney(u.tagged - u.spent)} gap)`),
      route: '/transactions', action: 'Review transactions',
      focus: { type: 'transactions', ids: uTxIds },
    });
  }

  // 2. Rehab spent exceeds budget (overrun)
  const overruns = props.filter(p => (p.rehabFunds || 0) > 0 && (p.rehab || 0) > p.rehabFunds + REHAB_TOL)
    .map(p => ({ p, over: p.rehab - p.rehabFunds }));
  if (overruns.length) {
    out.push({
      id: 'rehab-overrun', severity: 'high',
      title: `${overruns.length} rehab budget${overruns.length===1?'':'s'} exceeded`,
      detail: 'Rehab spent is over the budget you set on the property.',
      items: overruns.map(o => `${o.p.address} — ${fmtMoney(o.p.rehab)} spent vs ${fmtMoney(o.p.rehabFunds)} budget (${fmtMoney(o.over)} over)`),
      route: '/properties', action: 'Review properties',
      focus: { type: 'properties', ids: overruns.map(o => o.p.id) },
    });
  }

  // 3. W-9 missing on contractors that require a 1099 (≥ $600 YTD, or attorney)
  const year = parseInt(TODAY().slice(0,4));
  const w9Missing = s.contractors.filter(c => ten99Status(c, year) === 'w9_missing')
    .sort((a,b) => (b.ytd||0) - (a.ytd||0));
  if (w9Missing.length) {
    out.push({
      id: 'w9-missing', severity: 'high',
      title: `${w9Missing.length} contractor${w9Missing.length===1?'':'s'} need a W-9 before 1099s`,
      detail: `Paid ≥ $600 this year with no W-9 on file. Collect before January ${year+1} filing.`,
      items: w9Missing.map(c => `${c.name} — ${fmtMoney(c.ytd)} YTD`),
      route: '/contractors', action: 'Open address book',
      focus: { type: 'contractors', ids: w9Missing.map(c => c.id) },
    });
  }

  // 4. Sale date before purchase date (data-entry error)
  const badDates = props.filter(p => p.salesDate && p.purchaseDate && p.salesDate < p.purchaseDate);
  if (badDates.length) {
    out.push({
      id: 'date-order', severity: 'high',
      title: `${badDates.length} propert${badDates.length===1?'y has':'ies have'} a sale date before purchase`,
      detail: 'Sale date is earlier than the purchase date — likely a typo.',
      items: badDates.map(p => `${p.address} — bought ${fmtDate(p.purchaseDate)}, sold ${fmtDate(p.salesDate)}`),
      route: '/properties', action: 'Review properties',
      focus: { type: 'properties', ids: badDates.map(p => p.id) },
    });
  }

  // 5. Rent paid exceeds charge for the current month (possible misapplied payment)
  const overpaid = getLedgerForMonth(getCurrentMonth()).filter(r => r.paid - r.charge > 1);
  if (overpaid.length) {
    out.push({
      id: 'rent-overpaid', severity: 'low',
      title: `${overpaid.length} rent payment${overpaid.length===1?'':'s'} exceed the amount charged`,
      detail: 'Could be a prepayment or a misapplied payment — worth a glance.',
      items: overpaid.map(r => `${getTenant(r.tenantId)?.name || 'Tenant'} — paid ${fmtMoney(r.paid)} vs ${fmtMoney(r.charge)} charged`),
      route: '/rent', action: 'Open rent roll',
    });
  }

  // 6. Duplicate transactions (same date + amount + payee)
  const seen = {};
  for (const t of s.transactions) {
    if (!t.payee || !t.amount) continue;
    const key = `${t.date}|${t.amount}|${String(t.payee).toLowerCase().trim()}`;
    (seen[key] = seen[key] || []).push(t);
  }
  const dupes = Object.values(seen).filter(g => g.length > 1);
  if (dupes.length) {
    out.push({
      id: 'tx-dupes', severity: 'med',
      title: `${dupes.length} possible duplicate transaction${dupes.length===1?'':'s'}`,
      detail: 'Same date, amount, and payee appear more than once — check for a double bank import.',
      items: dupes.slice(0, 6).map(g => `${fmtDate(g[0].date)} · ${g[0].payee} · ${fmtMoney(Math.abs(g[0].amount))} ×${g.length}`),
      route: '/transactions', action: 'Review transactions',
      focus: { type: 'transactions', ids: dupes.flatMap(g => g.map(t => t.id)) },
    });
  }

  // 7. Orphaned transactions — tagged to a property address that no longer exists
  const addrSet = new Set(s.properties.map(p => (p.address || '').toLowerCase().trim()));
  // Sentinels + non-property overhead buckets (e.g. "Office") are valid tags, not orphans.
  const SENTINELS = new Set(['', 'multiple', ...OVERHEAD_PROJECTS.map(o => o.toLowerCase())]);
  const orphans = s.transactions.filter(t => {
    const pr = (t.project || '').toLowerCase().trim();
    if (SENTINELS.has(pr) || pr.startsWith('extract')) return false;
    return !addrSet.has(pr);
  });
  if (orphans.length) {
    out.push({
      id: 'tx-orphan', severity: 'med',
      title: `${orphans.length} transaction${orphans.length===1?'':'s'} tagged to an unknown property`,
      detail: 'These reference a property address that isn’t in your list — likely renamed or deleted.',
      items: Array.from(new Set(orphans.map(t => t.project))).slice(0, 6).map(pr => `“${pr}”`),
      route: '/transactions', action: 'Review transactions',
      focus: { type: 'transactions', ids: orphans.map(t => t.id) },
    });
  }

  // 8. Sold properties missing close-out financials
  const soldGaps = s.properties.filter(p => p.statusCode === 'I').map(p => {
    const want = ['salesPrice', 'salesDate', 'salesFees', 'salesCredits'];
    return { p, miss: want.filter(k => isEmptyVal(p[k])) };
  }).filter(x => x.miss.length);
  if (soldGaps.length) {
    out.push({
      id: 'sold-incomplete', severity: 'med',
      title: `${soldGaps.length} sold propert${soldGaps.length===1?'y is':'ies are'} missing close-out details`,
      detail: 'Closing costs or concessions weren’t recorded, so net profit may be overstated.',
      items: soldGaps.map(x => `${x.p.address} — missing ${x.miss.map(k => (FIELD_META[k]?.label || k).toLowerCase()).join(', ')}`),
      route: '/properties', action: 'Review properties',
      focus: { type: 'properties', ids: soldGaps.map(x => x.p.id) },
    });
  }

  // 9. Active properties missing fields expected at their current stage
  const stageGaps = s.properties.filter(p => !isArchived(p)).map(p => ({
    p, miss: (STAGE_EXPECTED_FIELDS[p.statusCode] || []).filter(k => isEmptyVal(p[k])),
  })).filter(x => x.miss.length);
  if (stageGaps.length) {
    out.push({
      id: 'stage-gaps', severity: 'low',
      title: `${stageGaps.length} propert${stageGaps.length===1?'y is':'ies are'} missing stage data`,
      detail: 'Fields normally filled by this point in the pipeline are still blank.',
      items: stageGaps.map(x => `${x.p.address} (${STATUS_LABEL[x.p.statusCode]}) — ${x.miss.map(k => (FIELD_META[k]?.label || k).toLowerCase()).join(', ')}`),
      route: '/properties', action: 'Review properties',
      focus: { type: 'properties', ids: stageGaps.map(x => x.p.id) },
    });
  }

  // Attach a content signature to each check so a cleared check reappears if its
  // underlying items change. Then drop any the user has marked done (same signature).
  out.forEach(issue => { issue.sig = checkSignature(issue); });
  return out;
}

// Stable signature of a check's contents (id + its item lines).
function checkSignature(issue) {
  const raw = issue.id + '|' + (issue.items || []).join('|');
  let h = 0;
  for (let i = 0; i < raw.length; i++) { h = (h * 31 + raw.charCodeAt(i)) | 0; }
  return issue.id + ':' + (h >>> 0).toString(36);
}

// All currently-failing checks, minus the ones the user cleared (by matching signature).
function getActiveIntegrityChecks() {
  const dismissed = (Store.state.uiState && Store.state.uiState.dismissedChecks) || {};
  return buildIntegrityChecks().filter(i => dismissed[i.id] !== i.sig);
}
function getDismissedIntegrityChecks() {
  const dismissed = (Store.state.uiState && Store.state.uiState.dismissedChecks) || {};
  return buildIntegrityChecks().filter(i => dismissed[i.id] === i.sig);
}
function dismissCheck(id, sig) {
  Store.update(s => {
    if (!s.uiState) s.uiState = {};
    if (!s.uiState.dismissedChecks) s.uiState.dismissedChecks = {};
    s.uiState.dismissedChecks[id] = sig;
  });
}
function restoreCheck(id) {
  Store.update(s => {
    if (s.uiState && s.uiState.dismissedChecks) delete s.uiState.dismissedChecks[id];
  });
}
function clearAllChecks(issues) {
  Store.update(s => {
    if (!s.uiState) s.uiState = {};
    if (!s.uiState.dismissedChecks) s.uiState.dismissedChecks = {};
    issues.forEach(i => { s.uiState.dismissedChecks[i.id] = i.sig; });
  });
}

// ────────── Auto-tag rules (editable; drive bank-import suggestions) ──────────
const DEFAULT_AUTO_TAG_RULES = [
  { pattern: 'lendinghome',              category: 'Interest Payment',   project: '',              conf: 99 },
  { pattern: 'sba loan',                 category: 'Loan Repayment',     project: '',              conf: 99 },
  { pattern: 'turbotenant',              category: 'Rental Income',      project: '',              conf: 92 },
  { pattern: 'hcv|charlottha',           category: 'Rental Income',      project: 'multiple',      conf: 85 },
  { pattern: 'csi community',            category: 'HOA Expense',        project: '',              conf: 85 },
  { pattern: 'lowes|home depot|menards', category: 'Job Supplies',       project: 'extract',       conf: 60 },
  { pattern: 'amazon|amzn',              category: 'Job Supplies',       project: 'extract',       conf: 55 },
  { pattern: 'zelle payment from',       category: 'Rental Income',      project: 'extract-zelle', conf: 90 },
  { pattern: '^check\\s+\\d+',           category: 'Contractor Payment', project: '',              conf: 50 },
  { pattern: 'microsoft|adobe|google',   category: 'Subscription',       project: '',              conf: 95 },
  { pattern: 'duke-energy|duke energy',  category: 'Utilities',          project: 'extract',       conf: 70 },
];
function ensureAutoTagRules(s) {
  if (!Array.isArray(s.autoTagRules)) {
    s.autoTagRules = DEFAULT_AUTO_TAG_RULES.map((r, i) => ({ id: 'atr' + (i + 1), ...r }));
  }
  return s.autoTagRules;
}
function getAutoTagRules() {
  if (!Array.isArray(Store.state.autoTagRules)) Store.update(s => ensureAutoTagRules(s));
  return Store.state.autoTagRules || [];
}
function compileAutoTagRule(r) { try { return new RegExp(r.pattern, 'i'); } catch (e) { return null; } }
function newAutoTagId() { return 'atr' + Date.now().toString(36) + Math.floor(Math.random() * 1e3) + deviceTag(); }
function addAutoTagRule(rule) {
  const id = newAutoTagId();
  Store.update(s => { ensureAutoTagRules(s); s.autoTagRules.push({ id, conf: 80, project: '', ...rule }); });
  return id;
}
function updateAutoTagRule(id, patch) {
  Store.update(s => { ensureAutoTagRules(s); const r = s.autoTagRules.find(x => x.id === id); if (r) Object.assign(r, patch); });
}
function deleteAutoTagRule(id) {
  Store.update(s => { ensureAutoTagRules(s); markDeleted(s, 'autoTagRules', id); s.autoTagRules = s.autoTagRules.filter(x => x.id !== id); });
}
function moveAutoTagRule(id, dir) {
  Store.update(s => {
    ensureAutoTagRules(s);
    const i = s.autoTagRules.findIndex(x => x.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= s.autoTagRules.length) return;
    const [r] = s.autoTagRules.splice(i, 1);
    s.autoTagRules.splice(j, 0, r);
  });
}
function resetAutoTagRules() {
  Store.update(s => { s.autoTagRules = DEFAULT_AUTO_TAG_RULES.map((r, i) => ({ id: 'atr' + (i + 1), ...r })); });
}

function markPaid(ledgerId, fullAmt) {
  Store.update(s => {
    const r = s.rentLedger.find(x => x.id === ledgerId);
    if (!r) return;
    r.paid = fullAmt != null ? fullAmt : r.charge;
    r.paidOn = s.today;
    // Remember the hand-entered figure: if a matching transaction is logged later,
    // the row picks it up but never drops BELOW what was recorded by hand.
    r.manualPaidAmt = r.paid;
    // A late fee is part of what was owed, so paying rent + fee is PAID, not overpaid.
    // Comparing against the bare charge meant the app asked for $2,048 (its own
    // Outstanding figure, fee included), you recorded exactly that, and it came back
    // "Overpaid · +$98 over".
    const owedTotal = (r.charge || 0) + lateFeeFor({ ...r, paid: 0 });
    r.status = r.paid > owedTotal ? 'overpaid' : r.paid >= (r.charge || 0) ? 'paid' : 'partial';
  });
}

// Settle a month at a reduced rate: lower the charge to what was actually accepted
// and mark it fully paid. Applies to this month's row only.
function settleReducedRent(ledgerId, newCharge) {
  Store.update(s => {
    const r = s.rentLedger.find(x => x.id === ledgerId);
    if (!r) return;
    r.originalCharge = r.originalCharge != null ? r.originalCharge : r.charge;
    r.charge = newCharge;
    r.reducedCharge = true;
    r.paid = newCharge;
    r.paidOn = s.today;
    r.status = 'paid';
  });
}

function markUnpaid(ledgerId) {
  Store.update(s => {
    const r = s.rentLedger.find(x => x.id === ledgerId);
    if (!r) return;
    r.paid = 0; r.paidOn = null; r.manualPaidAmt = null;
    r.status = rentStatusFor(r.month, s.today);
  });
}

// Fully undo a payment marked by accident: clears the paid amount, any linked
// transactions, and any reduced-rate settle, restoring the original charge.
// Sets noAutoMatch so auto-reconcile doesn't immediately re-link the same
// transactions; manually recording a payment or linking a transaction clears it.
function unmarkPayment(ledgerId) {
  Store.update(s => {
    const r = s.rentLedger.find(x => x.id === ledgerId);
    if (!r) return;
    if (r.originalCharge != null) { r.charge = r.originalCharge; r.originalCharge = null; }
    r.reducedCharge = false;
    r.paid = 0; r.paidOn = null; r.manualPaidAmt = null;
    r.linkedTxId = null; r.linkedTxIds = [];
    r.noAutoMatch = true;
    r.status = rentStatusFor(r.month, s.today);
  });
}

// Auto-reconcile: when a Rental Income transaction is tagged to a property for a month,
// mark that tenant's still-unpaid charge as paid and link it. Idempotent — only writes
// when an unlinked, unpaid charge finds a matching transaction.
function autoReconcileRentForMonth(month) {
  const s = Store.state;
  if (!month) return;
  // Rows that could still absorb payments: unpaid AND unlinked, or auto-linked but
  // underpaid (a second payment for the month may have arrived since the first was linked).
  const noLinks = r => !r.linkedTxId && !(r.linkedTxIds && r.linkedTxIds.length);
  const rows = (s.rentLedger || []).filter(r => r.month === month && !r.reducedCharge && !r.noAutoMatch && (
    ((r.paid || 0) === 0 && !r.linkedTxId) ||
    ((r.paid || 0) < r.charge && (r.linkedTxId || (r.linkedTxIds && r.linkedTxIds.length))) ||
    // Hand-marked partial with nothing linked yet: the real deposit may still be
    // logged in Transactions later — let it attach instead of stranding the row.
    ((r.paid || 0) > 0 && (r.paid || 0) < r.charge && noLinks(r))
  ));
  if (rows.length === 0) return;
  // Track consumption per tx — but a SPLIT transaction is consumed per property slice,
  // so one split covering several rentals can link to each of their ledger rows.
  const txById0 = new Map((s.transactions || []).map(t => [t.id, t]));
  // Keyed per applied month too, so one deposit spread over several months links to each month's row.
  const usedKey = (txId, propId, mo) => {
    const tx = txById0.get(txId);
    return ((tx && tx.splits && tx.splits.length) ? txId + ':' + propId : txId) + '@' + mo;
  };
  const usedTx = new Set();
  (s.rentLedger || []).forEach(r => {
    if (r.linkedTxId) usedTx.add(usedKey(r.linkedTxId, r.propertyId, r.month));
    (r.linkedTxIds || []).forEach(id => usedTx.add(usedKey(id, r.propertyId, r.month)));
  });
  const updates = [];
  for (const r of rows) {
    const prop = (s.properties || []).find(p => p.id === r.propertyId);
    if (!prop) continue;
    const tenant = (s.tenants || []).find(t => t.id === r.tenantId);
    const activeOnProp = (s.tenants || []).filter(t => t.propertyId === r.propertyId && t.status === 'active').length;
    const addrLower = (prop.address || '').toLowerCase().trim();
    const addrShort = addrLower.split(',')[0].replace(/\s*#\w+\s*$/, '').trim();
    const firstName = tenant && tenant.name ? tenant.name.split(' ')[0].toLowerCase() : '';
    const taggedToProp = pj => { const pl = (pj || '').toLowerCase().trim(); return pl && (pl === addrLower || pl.includes(addrShort) || addrLower.includes(pl)); };
    // Income transactions tagged to this property (direct or via a split slice) in the month.
    const cand = [];
    for (const tx of (s.transactions || [])) {
      if (usedTx.has(usedKey(tx.id, r.propertyId, month))) continue;
      if (!tx.date) continue;
      // Amount applied to this month (bank month by default, or the assigned month(s)).
      const amt = txRentAmtForMonth(tx, taggedToProp, month);
      if (!amt) continue;
      // If several tenants share the property, require the name to match to avoid mis-assigning.
      if (activeOnProp > 1 && firstName && !(tx.desc || '').toLowerCase().includes(firstName)) continue;
      cand.push({ tx, amt, nameMatch: firstName && (tx.desc || '').toLowerCase().includes(firstName) });
    }
    if (cand.length === 0) continue;
    // Prefer name matches and closeness to the charge. ALL matching transactions count
    // toward the month (multiple partial payments add up) — including new ones appended
    // to an already-linked, underpaid row.
    cand.sort((a, b) => (b.nameMatch - a.nameMatch) || (Math.abs(a.amt - r.charge) - Math.abs(b.amt - r.charge)));
    const existing = (r.linkedTxIds && r.linkedTxIds.length) ? r.linkedTxIds.slice() : (r.linkedTxId ? [r.linkedTxId] : []);
    const txIds = existing.concat(cand.map(c => c.tx.id).filter(id => !existing.includes(id)));
    if (txIds.length === existing.length && (r.paid || 0) > 0 && existing.length) continue; // nothing new for a linked row
    const primary = cand[0];
    cand.forEach(c => usedTx.add(usedKey(c.tx.id, r.propertyId, month)));
    updates.push({ id: r.id, txId: existing[0] || primary.tx.id, txIds, paidOn: primary.tx.date });
  }
  if (updates.length === 0) return;
  Store.update(st => {
    updates.forEach(u => {
      const r = st.rentLedger.find(x => x.id === u.id);
      if (!r) return;
      if ((r.paid || 0) > 0 && r.manualPaidAmt == null && !r.linkedTxId && !(r.linkedTxIds && r.linkedTxIds.length)) r.manualPaidAmt = r.paid;
      r.linkedTxId = u.txId;
      r.linkedTxIds = u.txIds;
      if (!r.paidOn) r.paidOn = u.paidOn || st.today;
    });
  });
  // Amounts are recomputed from the full linked set in syncLinkedRentAmounts.
}

// Re-validate auto-linked rent rows: drop linked transactions that were deleted or moved
// to a different month; if none remain, reset the charge to unpaid so it can re-match.
function validateRentLinks() {
  const s = Store.state;
  const txById = new Map((s.transactions || []).map(t => [t.id, t]));
  const okTx = (id, month) => { const tx = txById.get(id); return !!tx && txAppliedMonths(tx).has(month); };
  const changes = [];
  for (const r of (s.rentLedger || [])) {
    const ids = (r.linkedTxIds && r.linkedTxIds.length) ? r.linkedTxIds : (r.linkedTxId ? [r.linkedTxId] : []);
    if (ids.length === 0) continue;
    const valid = ids.filter(id => okTx(id, r.month));
    if (valid.length === ids.length && r.linkedTxIds && r.linkedTxIds.length) continue;
    if (valid.length === ids.length && !r.linkedTxIds) { changes.push({ id: r.id, valid }); continue; } // migrate legacy single link to array
    changes.push({ id: r.id, valid });
  }
  if (changes.length === 0) return;
  Store.update(st => {
    const curMonth = st.today.slice(0, 7);
    changes.forEach(ch => {
      const r = st.rentLedger.find(x => x.id === ch.id);
      if (!r) return;
      if (ch.valid.length === 0) {
        r.linkedTxId = null; r.linkedTxIds = []; r.paid = 0; r.paidOn = null;
        r.status = rentStatusFor(r.month, Store.state.today);
      } else {
        r.linkedTxIds = ch.valid;
        r.linkedTxId = ch.valid[0];
      }
    });
  });
}

// Keep auto-linked rent rows in sync with their transactions' CURRENT amounts, summing
// across ALL linked transactions (multiple payments in a month add up).
function syncLinkedRentAmounts() {
  const s = Store.state;
  const txById = new Map((s.transactions || []).map(t => [t.id, t]));
  const fixes = [];
  for (const r of (s.rentLedger || [])) {
    if (r.reducedCharge) continue; // settled at an accepted lower rate — manual settle is authoritative
    const ids = (r.linkedTxIds && r.linkedTxIds.length) ? r.linkedTxIds : (r.linkedTxId ? [r.linkedTxId] : []);
    if (ids.length === 0) continue;
    const prop = (s.properties || []).find(p => p.id === r.propertyId);
    if (!prop) continue;
    const addrLower = (prop.address || '').toLowerCase().trim();
    const addrShort = addrLower.split(',')[0].replace(/\s*#\w+\s*$/, '').trim();
    const taggedToProp = pj => { const pl = (pj || '').toLowerCase().trim(); return pl && (pl === addrLower || pl.includes(addrShort) || addrLower.includes(pl)); };
    let sum = 0, anyTx = false, lastDate = null;
    for (const id of ids) {
      const tx = txById.get(id);
      if (!tx) continue;                                  // deletion handled by validateRentLinks
      const amt = txRentAmtForMonth(tx, taggedToProp, r.month); // month move handled by validateRentLinks
      if (!amt) continue;
      anyTx = true;
      sum += amt;
      if (!lastDate || tx.date > lastDate) lastDate = tx.date;
    }
    if (!anyTx) {
      // Every link points at money that isn't rent for this month (e.g. a security
      // deposit that used to count). Clear the links so the month reads as unpaid
      // and can match the real payment — unless an amount was entered by hand.
      if (r.manualPaidAmt == null && (r.paid || 0) > 0) fixes.push({ id: r.id, paid: 0, status: rentStatusFor(r.month, s.today), paidOn: null, unlink: true });
      continue;
    }
    // Show exactly what was collected — no cap at the charge; over-collection is flagged.
    // A hand-entered amount acts as a floor: matching a transaction can only raise the
    // figure, never quietly overwrite what was recorded manually (Unmark clears it).
    const newPaid = Math.max(sum, r.manualPaidAmt || 0);
    const newStatus = newPaid > r.charge ? 'overpaid' : newPaid >= r.charge ? 'paid' : 'partial';
    if (newPaid !== r.paid || newStatus !== r.status) fixes.push({ id: r.id, paid: newPaid, status: newStatus, paidOn: lastDate });
  }
  if (fixes.length === 0) return;
  Store.update(st => {
    fixes.forEach(f => { const r = st.rentLedger.find(x => x.id === f.id); if (r) { r.paid = f.paid; r.status = f.status; r.paidOn = f.paidOn; if (f.unlink) { r.linkedTxIds = []; r.linkedTxId = null; } } });
  });
}

// Reconcile rent across every month that has rental-income transactions (each payment
// connects to the month it was dated in), plus the current month. Posts any missing
// charge rows first so a payment always has a charge to land on.
function reconcileRentAcrossMonths() {
  validateRentLinks();
  const s = Store.state;
  const months = new Set([s.today.slice(0, 7)]);
  (s.transactions || []).forEach(tx => {
    if (!tx.date) return;
    const isRentDirect = tx.amount > 0 && tx.project && /rent/i.test(tx.category || '');
    const isRentSplit = tx.splits && tx.splits.some(sp => /rent/i.test(sp.category || tx.category || ''));
    if ((isRentDirect || isRentSplit) && tx.date) { months.add(tx.date.slice(0, 7)); txAppliedMonths(tx).forEach(m => m && months.add(m)); }
  });
  months.forEach(m => ensureLedgerForMonth(m));
  months.forEach(m => autoReconcileRentForMonth(m));
  syncLinkedRentAmounts();
}

const STAGE_LABEL_MAP = {
  A:'A - Coming Soon', B:'B - Rehab Not Started', C:'C - Rehab',
  D:'D - Ready To Rent', E:'E - Ready To List', F:'F - On Market',
  G:'G - Under Contract', H:'H - Pending 1031', I:'I - Sold',
  J:'J - Failed', K:'K - Rental',
};

// Property field metadata — drives close-out prompts, "fill missing" dialogs,
// and the integrity gap checks so labels/types live in one place.
const FIELD_META = {
  purchaseDate:    { label: 'Purchase date',            kind: 'date'  },
  purchasePrice:   { label: 'Purchase price',           kind: 'money' },
  acqEarnest:      { label: 'Earnest money (buy)',      kind: 'money' },
  acqDDFee:        { label: 'Due-diligence fee (buy)',  kind: 'money' },
  acqExchangeFunds:{ label: '1031 funds brought in (buy)', kind: 'money' },
  rehabFunds:      { label: 'Rehab budget',             kind: 'money' },
  rehab:           { label: 'Rehab spent',              kind: 'money' },
  interest:        { label: 'Interest accrued',         kind: 'money' },
  listPrice:       { label: 'List price',               kind: 'money' },
  salesDate:       { label: 'Sale date',                kind: 'date'  },
  salesPrice:      { label: 'Sale price',               kind: 'money' },
  salesFees:       { label: 'Closing costs',            kind: 'money' },
  salesCredits:    { label: 'Seller concessions',       kind: 'money' },
  salesLoanPayoff: { label: 'Loan payoff at closing',   kind: 'money' },
  atmoreLoanPrincipal: { label: 'Atmore loan principal',  kind: 'money' },
  atmoreLoanPayoff: { label: 'Atmore loan payoff',        kind: 'money' },
  saleDDCollected: { label: 'Due-diligence fee collected', kind: 'money' },
  saleEarnest:     { label: 'Earnest money (sale)',     kind: 'money' },
  exchangeFunds:   { label: '1031 funds rolled out (sale)', kind: 'money' },
};

// Keys changeStage will persist when present in opts.
const STAGE_PERSIST_KEYS = [
  'purchaseDate','purchasePrice','purchaseFees','purchaseCredits','purchaseFeeItems','saleFeeItems','rehabFunds','rehab','interest','listPrice',
  'acqEarnest','acqDDFee','acqExchangeFunds',
  'salesDate','saleSigningDate','saleSigningTime','salesPrice','salesFees','salesCredits','salesLoanPayoff','saleDDCollected','saleEarnest',
  'rehabDraws','saleCreditsReceived',
  'atmoreLoanPrincipal','atmoreLoanPayoff',
  'exchangeFunds','interestCredit','otherFees','cashToClose','cashReceivedAtClose','grossProfit','failedReason',
  'attorney','attorneyContact','saleAttorney','buyerDDDate','expectedCloseDate','contractDate',
];

// Fields a property is expected to have once it reaches a given stage.
// Drives the "fill missing data" prompt on forward moves + integrity gap flags.
// (G — Under Contract has its own dedicated dialog, so it's not in this generic map.)
const STAGE_EXPECTED_FIELDS = {
  C: ['purchaseDate', 'rehabFunds'],     // entering Rehab → acquired + has a budget
  D: ['rehab'],                          // Ready to Rent → rehab spend recorded
  E: ['rehab'],                          // Ready to List → rehab spend recorded
  F: ['listPrice'],                      // On Market → asking price set
};

// Utilities tracked per property. Drives the Utilities tab/editor and the
// "leaving Coming Soon" setup prompt.
const UTILITY_TYPES = [
  { key: 'electric', label: 'Electric',      icon: '⚡' },
  { key: 'water',    label: 'Water / sewer', icon: '💧' },
  { key: 'gas',      label: 'Gas',           icon: '🔥' },
  { key: 'trash',    label: 'Trash',         icon: '🗑' },
];
const UTILITY_STATUS = { '': 'Not set up', on: 'On — our name', transferred: 'Transferred', off: 'Off' };
const UTILITY_STATUS_TONE = { '': 'ghost', on: 'sage', transferred: 'blue', off: 'brick' };

// True once any utility has a provider, account, non-default status, or a note.
// The note counts: it is the only field on a note-only setup, and callers use this
// to decide whether the whole utilities object is worth keeping.
function utilitiesSetUp(p) {
  const u = p && p.utilities;
  if (!u) return false;
  if (u.note) return true;
  return UTILITY_TYPES.some(t => {
    const r = u[t.key];
    return r && (r.provider || r.account || (r.status && r.status !== ''));
  });
}

function isEmptyVal(v) { return v == null || v === '' || (typeof v === 'number' && isNaN(v)); }

// Expected-but-empty fields for a property entering `code`.
function missingExpectedFields(p, code) {
  return (STAGE_EXPECTED_FIELDS[code] || []).filter(k => isEmptyVal(p[k]));
}

function changeStage(propId, newCode, opts = {}) {
  Store.update(s => {
    const p = s.properties.find(x => x.id === propId);
    if (!p) return;
    const oldCode = p.statusCode;
    if (oldCode === newCode) return;
    p.statusCode = newCode;
    p.status = STAGE_LABEL_MAP[newCode] || newCode;
    // Apply optional field updates (close-out, stage data, etc.)
    STAGE_PERSIST_KEYS.forEach(k => { if (opts[k] !== undefined) p[k] = opts[k]; });
    // Push to history
    p.stageHistory = p.stageHistory || [];
    p.stageHistory.push({
      from: oldCode, to: newCode,
      at: s.today,
      note: opts.note || '',
      by: opts.by || 'user',
    });
  });
}

// Legacy alias
const advanceStage = changeStage;

// Edit close-out / sale financials WITHOUT a stage change. changeStage no-ops when
// oldCode === newCode, so an already-Sold property needs this to persist edits.
// Only writes the close-out-relevant keys; logs an audit note if one is supplied.
function updateCloseout(propId, fields = {}) {
  Store.update(s => {
    const p = s.properties.find(x => x.id === propId);
    if (!p) return;
    STAGE_PERSIST_KEYS.forEach(k => { if (fields[k] !== undefined) p[k] = fields[k]; });
    if (fields.note) {
      p.stageHistory = p.stageHistory || [];
      p.stageHistory.push({ from: p.statusCode, to: p.statusCode, at: s.today, note: fields.note, by: 'user' });
    }
  });
}

function daysInCurrentStage(p) {
  if (!p.stageHistory || p.stageHistory.length === 0) return null;
  const last = p.stageHistory[p.stageHistory.length - 1];
  return daysBetween(last.at, TODAY());
}

function stageBackwardCount(p) {
  const hist = p.stageHistory || [];
  let n = 0;
  for (let i = 1; i < hist.length; i++) {
    const prev = STATUS_ORDER.indexOf(hist[i-1].to);
    const curr = STATUS_ORDER.indexOf(hist[i].to);
    if (prev >= 0 && curr >= 0 && curr < prev) n++;
  }
  return n;
}

function tagTransaction(txId, fields) {
  Store.update(s => {
    const i = s.transactions.findIndex(x => x.id === txId);
    if (i === -1) return;
    // Replace the row object AND the array with fresh references so every
    // consumer (including any memoized list) re-renders immediately — an
    // in-place Object.assign keeps the same refs and can leave the view stale
    // until a full reload.
    s.transactions[i] = { ...s.transactions[i], ...fields };
    s.transactions = s.transactions.slice();
  });
}

// ─── Applies-to month (income booked to a different month than the bank date) ───
// tx.applyMonths / split.applyMonths = [{ ym:'YYYY-MM', amount }]. Absent = bank month.
function txMonthAlloc(amount, date, applyMonths) {
  const list = (applyMonths || []).filter(a => a && /^\d{4}-\d{2}$/.test(a.ym || ''));
  if (!list.length) return [{ ym: (date || '').slice(0, 7), amount: amount || 0 }];
  return list.map(a => ({ ym: a.ym, amount: Number(a.amount) || 0 }));
}
// Every month a transaction (or any of its slices) applies to.
function txAppliedMonths(tx) {
  const out = new Set();
  if (tx.splits && tx.splits.length) tx.splits.forEach(sp => txMonthAlloc(sp.amount, tx.date, sp.applyMonths).forEach(a => out.add(a.ym)));
  else txMonthAlloc(tx.amount, tx.date, tx.applyMonths).forEach(a => out.add(a.ym));
  return out;
}
// Rent amount from tx that lands on one property in one applied month.
// Rent only: a security deposit is held for the tenant, not rent ("Rental Security
// Deposit" matched /rent/ and was being counted as a month's payment), and anything
// excluded from the Rental P&L by hand is left out here too, so both pages agree.
function isRentPaymentCat(cat, exFlag) {
  return /rent/i.test(cat || '') && !/security\s*deposit/i.test(cat || '') && exFlag !== true;
}
function txRentAmtForMonth(tx, taggedToProp, month) {
  const inMo = (amt, ap) => txMonthAlloc(amt, tx.date, ap).filter(a => a.ym === month).reduce((s, a) => s + a.amount, 0);
  if (tx.splits && tx.splits.length) {
    return tx.splits.filter(sp => taggedToProp(sp.project) && isRentPaymentCat(sp.category || tx.category || '', sp.pnlExclude) && sp.amount > 0)
      .reduce((a, sp) => a + Math.max(0, inMo(sp.amount, sp.applyMonths)), 0);
  }
  if (tx.amount > 0 && taggedToProp(tx.project) && isRentPaymentCat(tx.category, tx.pnlExclude)) return Math.max(0, inMo(tx.amount, tx.applyMonths));
  return 0;
}
// items: [{ txId, slice (index|null), months: [{ym, amount}] | null }] — one batched update.
function setTxApplyMonths(items) {
  if (!items || !items.length) return;
  Store.update(s => {
    s.transactions = s.transactions.map(t => {
      const mine = items.filter(it => it.txId === t.id);
      if (!mine.length) return t;
      const n = { ...t };
      mine.forEach(it => {
        const bankYm = (t.date || '').slice(0, 7);
        const total = it.slice != null && n.splits ? (n.splits[it.slice] || {}).amount : n.amount;
        let ms = (it.months || []).filter(a => a.ym && (Number(a.amount) || 0) !== 0).map(a => ({ ym: a.ym, amount: Math.round(Number(a.amount) * 100) / 100 }));
        if (ms.length === 1 && ms[0].ym === bankYm && Math.abs(ms[0].amount - (total || 0)) < 0.005) ms = [];
        const val = ms.length ? ms : null;
        if (it.slice != null && n.splits) { n.splits = n.splits.map((sp, i) => i === it.slice ? { ...sp, applyMonths: val } : sp); }
        else n.applyMonths = val;
      });
      return n;
    });
  });
  try { reconcileRentAcrossMonths(); } catch (e) { console.warn('rent reconcile after month assign', e); }
}

// items: [{ txId, slice (index|null), value: true|false }] — include/exclude rows from the Rental P&L.
function setTxPnlExclude(items) {
  if (!items || !items.length) return;
  Store.update(s => {
    s.transactions = s.transactions.map(t => {
      const mine = items.filter(it => it.txId === t.id);
      if (!mine.length) return t;
      const n = { ...t };
      mine.forEach(it => {
        if (it.slice != null && n.splits) n.splits = n.splits.map((sp, i) => i === it.slice ? { ...sp, pnlExclude: !!it.value } : sp);
        else n.pnlExclude = !!it.value;
      });
      return n;
    });
  });
}

// Bulk variant: one Store.update (one re-render, one save, one sync) for many rows.
function tagTransactions(txIds, fields) {
  const ids = new Set(txIds);
  if (!ids.size) return;
  Store.update(s => {
    s.transactions = s.transactions.map(t => ids.has(t.id) ? { ...t, ...fields } : t);
  });
}

// ─── Unique id minting ───
// Ids used to be prefix+(list.length+100), which reuses an id after any delete:
// two rows share one id, and every sync/round-trip collapses them (the later row
// wins, the earlier row's fields look "lost"). Take max existing suffix + 1 and
// verify uniqueness before returning.
// Max-suffix+1 is only unique on ONE machine: two people adding a task at the
// same time both compute rm151, and the sync then merges two unrelated records
// into one (each seeing a blend of the other's fields). A short per-device tag
// makes concurrently-minted ids distinct — rm151k3 vs rm151b7.
// A function, not a const: nextId runs from Store.load() at module top level, before
// any const declared this far down is initialized — referencing one there throws
// (ReferenceError: before initialization) and the app never mounts.
var _deviceTagCache = null;
function deviceTag() {
  if (_deviceTagCache) return _deviceTagCache;
  let t = null;
  try { t = localStorage.getItem('device_tag'); } catch (e) {}
  // Always a letter first, so the tag can never be read as more digits of the counter.
  if (!t || !/^[a-z][a-z0-9]$/.test(t)) {
    t = 'abcdefghijklmnopqrstuvwxyz'[Math.floor(Math.random() * 26)] + Math.random().toString(36).slice(2, 3).replace(/[^a-z0-9]/g, 'q');
    try { localStorage.setItem('device_tag', t); } catch (e) {}
  }
  _deviceTagCache = t || 'zz';
  return _deviceTagCache;
}
function nextId(list, prefix, start) {
  const rows = Array.isArray(list) ? list : [];
  const used = new Set(rows.map(r => String(r && r.id || '')));
  // No trailing $ — ids now carry a device tag after the number, and the
  // high-water mark must still see them or numbers would be handed out twice.
  const rx = new RegExp('^' + prefix + '(\\d+)');
  let n = start;
  for (const r of rows) {
    const m = String(r && r.id || '').match(rx);
    // A malformed id (absurdly long digit run) parses to Infinity/NaN, and a
    // non-finite high-water mark poisons every id minted afterwards.
    // Poison ids (13+ digits) are excluded so the counter stays in the normal range.
    if (m && m[1].length <= 12) { const v = parseInt(m[1], 10); if (Number.isFinite(v)) n = Math.max(n, v + 1); }
  }
  if (!Number.isFinite(n)) n = start;
  // Hard bound. This search must never be able to block the tab: a spin here
  // freezes the whole app with no error, which is unreportable and unfixable
  // from the outside.
  let guard = 0;
  while ((used.has(prefix + n) || used.has(prefix + n + deviceTag())) && guard < 200000) { n++; guard++; }
  if (guard >= 200000) {
    try { BC('nextId:GUARD-TRIPPED prefix=' + prefix + ' rows=' + rows.length + ' n=' + n); } catch (e) {}
    return prefix + Date.now() + deviceTag();
  }
  try { if (guard > 500) BC('nextId:slow prefix=' + prefix + ' scanned=' + guard); } catch (e) {}
  return prefix + n + deviceTag();
}
// Repairs rows that already collided. Only the LATER holder of an id is re-minted,
// so every existing propertyId/tenantId reference keeps pointing at the first row —
// nothing is silently re-parented. Parent collections (properties, tenants, hoas)
// have children hanging off their id, so re-keying them is ambiguous by nature: the
// automatic pass on load touches leaf collections only, and { deep: true } (the
// explicit "Create columns & backfill" action) handles parents, recording every
// change in state._idRepairs so the reassignment is visible instead of silent.
// Specs live inside the function: Store.load() runs at top level, before any
// module-scope const below it is initialized.
// Detail rows (draws, fee items, splits, histories) used to be identified by
// their position in the list, so two people appending one both made "row 3"
// and a sync replaced the whole group. Give every one a permanent id instead.
// Runs on load AND on every save, so rows created anywhere in the UI get one
// without each editor having to know about it.
function stampRowIds(state) {
  const nid = () => 'rw' + Math.random().toString(36).slice(2, 9);
  let n = 0;
  const mark = (arr, key) => (arr || []).forEach(r => { if (r && !r[key]) { r[key] = key === 'drawId' ? 'dw' + Math.random().toString(36).slice(2, 9) : nid(); n++; } });
  (state.exchanges || []).forEach(e => mark(e.draws, 'drawId'));
  (state.properties || []).forEach(p => { mark(p.stageHistory, 'rowId'); mark(p.purchaseFeeItems, 'rowId'); mark(p.saleFeeItems, 'rowId'); });
  (state.transactions || []).forEach(t => mark(t.splits, 'rowId'));
  (state.tenants || []).forEach(t => mark(t.rentHistory, 'rowId'));
  return n;
}

// Collections whose ids are minted with a per-device tag, so two devices can
// never mint the same id. A shared id here therefore means ONE record imported
// twice — the fix is to collapse them (newest write wins), not to re-mint, which
// would leave the same payment or absence showing twice.
// The list is inline for the same reason dedupeIds inlines its specs: Store.load()
// runs at top level, before any module-scope const below it is initialized.
function collapseDuplicateRecords(state) {
  const colls = ['spendLog', 'employees', 'timeOff', 'reminders', 'maintenance', 'offers'];
  let removed = 0;
  for (const coll of colls) {
    const rows = state[coll];
    if (!Array.isArray(rows) || !rows.length) continue;
    const keep = new Map();
    for (const r of rows) {
      if (!r || r.id == null || r.id === '') { removed++; continue; }
      const id = String(r.id);
      const prev = keep.get(id);
      if (!prev) { keep.set(id, r); continue; }
      removed++;
      if (String(r.updatedAt || '') >= String(prev.updatedAt || '')) keep.set(id, r);
    }
    if (keep.size !== rows.length) state[coll] = [...keep.values()];
  }
  return removed;
}

// Duplicates that already escaped under DIFFERENT ids (the re-mint bug above, or two
// devices logging the same absence / person before syncing). Same person + same dates
// + same type is the same absence; same name is the same person. Keep the oldest copy,
// tombstone the rest so the delete reaches SharePoint and every other device, and
// re-point time off at the surviving employee id.
function collapseContentDuplicates(state) {
  let removed = 0;
  const older = (a, b) => String(a.updatedAt || '') <= String(b.updatedAt || '') ? a : b;
  const collapse = (coll, keyOf, onDrop) => {
    const rows = state[coll];
    if (!Array.isArray(rows) || rows.length < 2) return;
    const keep = new Map();
    for (const r of rows) {
      if (!r) continue;
      const k = keyOf(r); if (!k) { keep.set('id:' + r.id, r); continue; }
      const prev = keep.get(k);
      if (!prev) { keep.set(k, r); continue; }
      const win = older(prev, r), lose = win === prev ? r : prev;
      keep.set(k, win); removed++;
      // Same id on both copies = one record delivered twice; no delete to record.
      if (String(lose.id) !== String(win.id)) { try { markDeleted(state, coll, lose.id); } catch (e) {} }
      if (onDrop) onDrop(lose, win);
    }
    if (keep.size !== rows.length) state[coll] = [...keep.values()];
  };
  const empRemap = new Map();
  collapse('employees', e => String(e.name || '').trim().toLowerCase(), (lose, win) => empRemap.set(String(lose.id), win.id));
  if (empRemap.size) (state.timeOff || []).forEach(t => { const w = empRemap.get(String(t.employeeId)); if (w) t.employeeId = w; });
  collapse('timeOff', t => t.startDate ? [t.employeeId, t.startDate, t.endDate || t.startDate, t.type || 'pto', t.halfDay ? 'h' : 'f'].join('|') : '');
  // Byte-identical rows under different ids — what the re-mint bug manufactured for
  // tasks and the spend log. Everything but id / updatedAt must match exactly, so a
  // genuinely repeated check or task with any difference at all is left alone.
  const identical = r => { try { const c = { ...r }; delete c.id; delete c.updatedAt; return JSON.stringify(c, Object.keys(c).sort()); } catch (e) { return ''; } };
  for (const coll of ['reminders', 'spendLog', 'maintenance', 'offers']) collapse(coll, identical);
  return removed;
}

// Properties used to carry dueDiligenceFee / dueDiligenceDays / dueDiligenceDeadline as
// aliases of acqDDFee / ddDate. They have no sheet column, so they never reached
// SharePoint and showed up as permanent schema drift. Fold any value into the real
// field (only when it is empty) and drop the aliases. Offers keep their own copies —
// those are real columns.
function foldLegacyPropDDFields(state) {
  let changed = false;
  (state.properties || []).forEach(p => {
    if ('dueDiligenceFee' in p) {
      if (p.acqDDFee == null && p.dueDiligenceFee != null) p.acqDDFee = p.dueDiligenceFee;
      delete p.dueDiligenceFee; changed = true;
    }
    if ('dueDiligenceDeadline' in p) {
      if (!p.ddDate && p.dueDiligenceDeadline) p.ddDate = p.dueDiligenceDeadline;
      delete p.dueDiligenceDeadline; changed = true;
    }
    if ('dueDiligenceDays' in p) { delete p.dueDiligenceDays; changed = true; }
    // expectedCloseDate retired — the offer's proposed close now lives in saleSigningDate.
    if (p.expectedCloseDate) { if (!p.saleSigningDate) p.saleSigningDate = p.expectedCloseDate; p.expectedCloseDate = null; changed = true; }
  });
  return changed;
}

// Ids minted while the high-water mark was corrupted carry an absurd digit run
// (rm1555252525686525000...). They are locally valid but far past SharePoint's
// numeric range, so those records are refused on every push and show up forever
// as "present here / missing in SharePoint" in the divergence export. Re-mint them
// to a normal id. Parent collections are excluded: children hang off their ids, so
// re-keying one silently re-parents rows — those are handled by the explicit
// "Create columns & backfill" repair instead.
function remintPoisonIds(state) {
  // Inline, not a module-scope const: Store.load() runs at top level, before any
  // const declared below it is initialized (same trap dedupeIds documents).
  const POISON_PARENTS = new Set(['properties', 'tenants', 'hoas', 'exchanges']);
  // Only real record collections — never meta arrays (_intentDeletes, tombstones,
  // _idRepairs…), whose entries carry an "id" that names ANOTHER record; re-minting
  // those lost the delete for the poisoned server copy and recorded a bogus one.
  const RECORD_COLLS = ['transactions', 'rentLedger', 'contractors', 'refis', 'leads', 'offers', 'reminders',
    'maintenance', 'webAccounts', 'spendLog', 'employees', 'timeOff'];
  const changes = [];
  const pendingDeletes = [];
  RECORD_COLLS.forEach(coll => {
    const rows = state[coll];
    if (!Array.isArray(rows) || POISON_PARENTS.has(coll)) return;
    // 16+ digits. A normal id is a counter of up to 12 digits plus a 2-character device
    // tag, and a tag made of digits (like "18") runs straight on from the counter, so a
    // healthy id can show 14 digits in a row. The old 13-digit cutoff flagged those as
    // poison and re-minted them on every open: the id changed each time, the split
    // parts lost their parent, and other computers pulled an unsplit copy.
    const poison = rows.filter(r => r && typeof r === 'object' && /^[a-z]+\d{16,}/i.test(String(r.id || '')));
    if (!poison.length) return;
    // Linear, not quadratic: with 20,000 poisoned rows, calling nextId (a full scan)
    // per row froze the tab at "Loading…" for minutes.
    const used = new Set(rows.map(r => String(r && r.id || '')));
    const hw = {};
    // High-water from HEALTHY ids only — a poison id's leading digits would push the
    // counter into the billions and every later mint would follow it there.
    rows.forEach(r => { const m = String(r && r.id || '').match(/^([a-z]+)(\d{1,12})(?!\d)/i); if (m) hw[m[1]] = Math.max(hw[m[1]] || 100, parseInt(m[2], 10) + 1); });
    const tag = deviceTag();
    poison.forEach(r => {
      const from = String(r.id), prefix = from.match(/^([a-z]+)/i)[1];
      let n = hw[prefix] || 100;
      while (used.has(prefix + n) || used.has(prefix + n + tag)) n++;
      hw[prefix] = n + 1;
      r.id = prefix + n + tag; used.add(r.id);
      pendingDeletes.push([coll, from]);
      changes.push({ coll, from, to: r.id, why: 'id out of range', at: new Date().toISOString() });
    });
  });
  pendingDeletes.forEach(([coll, from]) => { try { markDeleted(state, coll, from); } catch (e) {} });
  if (changes.length) state._idRepairs = (state._idRepairs || []).concat(changes).slice(-100);
  return changes.length;
}

function dedupeIds(state, opts) {
  let dropped = 0;
  // Duplicate ids in these collections were the source of the calendar's phantom
  // duplicates: two records sharing an id produce two events with the SAME key, so
  // React renders both and completing one completes the other. Only contractors,
  // refis and leads were ever checked — reminders, maintenance, time off, employees
  // and offers, all of which feed the calendar, were not.
  const leaf = [
    ['contractors','c',100], ['refis','rf',100], ['leads','ld',100],
    ['reminders','rm',101], ['maintenance','mt',101], ['timeOff','to',101],
    ['employees','em',1], ['offers','of',101],
  ];
  const parent = [['properties','p',1000],['tenants','tn',100],['hoas','h',100],['exchanges','ex',100]];
  const specs = (opts && opts.deep) ? leaf.concat(parent) : leaf;
  const changes = [];
  for (const [coll, prefix, start] of specs) {
    const rows = state[coll]; if (!Array.isArray(rows)) continue;
    const seen = new Map();
    const sigOf = r => { try { const c = { ...r }; delete c.updatedAt; return JSON.stringify(c); } catch (e) { return Math.random(); } };
    const drop = new Set();
    for (const r of rows) {
      if (!r) continue;
      const id = String(r.id || '');
      const prev = id ? seen.get(id) : null;
      if (prev && sigOf(prev) === sigOf(r)) {
        // Same id, same content: the same record delivered twice (a double pull, a
        // duplicated server row). Re-minting this manufactured a brand-new duplicate
        // that then synced everywhere — the multiplication bug. Drop it instead.
        drop.add(r); dropped++;
        continue;
      }
      if (!id || prev) {
        r.id = nextId(rows, prefix, start);
        changes.push({ coll, from: id || '(blank)', to: r.id, at: new Date().toISOString() });
      }
      seen.set(String(r.id), r);
    }
    if (drop.size) state[coll] = rows.filter(r => !drop.has(r));
  }
  if (changes.length) state._idRepairs = (state._idRepairs || []).concat(changes).slice(-100);
  return changes.length + dropped;
}
// A tombstone whose record is still here is self-contradictory: the record was
// re-created (or the delete was never real) and the delete is the stale half.
// Left in place it removes that record on the next sync of EVERY device — and
// takes anything hanging off it, like a person's time off. Drop those, and drop
// deletes older than the record they name.
// Rent rows whose status contradicts their money. Two cases: a charge marked collected
// with nothing paid against it, and a fully-past charge still reading "Due". Written by an old
// addTenant that stamped every back-filled month 'paid' while paid stayed 0 (both
// arms of its ternary said 'paid'), so real money owed was hidden from Outstanding,
// "Owed today" and the rent roll's Due/Late filters — and rides to every other
// machine through the sync. Reset the status with the same rule the rest of the file
// uses; a zero-charge row is a legitimate no-rent month, so leave those alone.
// A transaction with nothing in it at all — no date, amount, description, payee,
// category, property or splits. Only an accidental empty save (or an empty imported
// row) produces one; it can't be tagged, reconciled or reported on, and it inflates
// the ledger count and the untagged badge. Dropping it locally propagates as a normal
// delete on the next push, so it doesn't come back from the other machine.
function dropBlankTransactions(state) {
  const rows = state.transactions;
  if (!Array.isArray(rows) || !rows.length) return 0;
  const blank = r => !r || (!r.date && !r.desc && !r.payee && !r.category && !r.project &&
    (r.amount == null || r.amount === '') && !(r.splits && r.splits.length) && !r.notes);
  const keep = rows.filter(r => !blank(r));
  if (keep.length === rows.length) return 0;
  const dropped = rows.length - keep.length;
  state.transactions = keep;
  return dropped;
}
// One-time repair (2026-12) for the yes/no misread: SharePoint returns "FALSE" as a
// word and the loader read any word as true, so most rent rows came back flagged
// reducedCharge + noAutoMatch (freezing their paid amount and blocking payments from
// matching), and some yes/no fields were left as the strings "TRUE"/"FALSE".
function healBoolFlags(state) {
  if (state._boolFlagHeal1) return 0;
  const isYes = v => v === true || v === 'TRUE' || v === 'true' || v === 1 || v === '1';
  let fixed = 0;
  (state.rentLedger || []).forEach(r => {
    if (r.reducedCharge && r.originalCharge == null) { r.reducedCharge = false; fixed++; }
    if (r.noAutoMatch) { r.noAutoMatch = false; fixed++; }
    if (typeof r.lateFeeWaived === 'string') { r.lateFeeWaived = isYes(r.lateFeeWaived); fixed++; }
  });
  (state.tenants || []).forEach(t => {
    if (typeof t.lateFeePerDay === 'string') { t.lateFeePerDay = isYes(t.lateFeePerDay); fixed++; }
  });
  state._boolFlagHeal1 = true;
  return fixed || 1;
}
// A "settled at a lower rate" month always has its paid amount equal to the lowered
// charge and is never a prorated month. A flag on a prorated or still-underpaid month
// is left over from the yes/no misread, and it froze the month so later payments
// (a housing-authority deposit moved into it) never counted. Runs on every open.
function isRealReducedSettle(r) {
  return !!r && r.reducedCharge === true && r.originalCharge != null && r.originalCharge !== '' &&
    r.prorateDays == null && (Number(r.paid) || 0) >= (Number(r.charge) || 0) - 0.005;
}
function healReducedFlags(state) {
  let fixed = 0;
  (state.rentLedger || []).forEach(r => { if (r.reducedCharge && !isRealReducedSettle(r)) { r.reducedCharge = false; fixed++; } });
  return fixed;
}
function healRentStatuses(state) {
  const rows = state.rentLedger;
  if (!Array.isArray(rows) || !rows.length) return 0;
  // state.today is the app clock; fall back to the real one so this can never
  // compare against an empty string (which silently made every row 'upcoming').
  let cur = String(state.today || '').slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(cur)) { try { cur = new Date().toISOString().slice(0, 7); } catch (e) { cur = ''; } }
  let fixed = 0;
  for (const r of rows) {
    if (!r) continue;
    // Nothing has actually been paid against a real charge, so no "collected" or
    // "Due" reading is defensible: a month that has fully passed is Late. This also
    // catches rows an earlier build of this heal mislabelled 'upcoming' because it
    // ran before the app clock was populated.
    const claimsPaid = r.status === 'paid' || r.status === 'overpaid';
    // Also catches CURRENT-month rows left at 'upcoming' by an older build's
    // date-blind rule — past the 5th they are genuinely late, past the 11th they
    // warrant a notice, and that is how the rent roll should read.
    const staleDue = r.status === 'upcoming' && rentStatusFor(r.month, state.today) !== 'upcoming';
    if (!claimsPaid && !staleDue) continue;
    if ((r.paid || 0) > 0 || (r.charge || 0) <= 0) continue;
    if (r.reducedCharge) continue;              // settled at an agreed lower rate
    if (r.linkedTxId || (r.linkedTxIds && r.linkedTxIds.length)) continue;  // a real payment is attached
    r.status = rentStatusFor(r.month, state.today);
    if (claimsPaid) r.paidOn = null;
    fixed++;
  }
  return fixed;
}

function clearContradictedTombstones(state) {
  const tombs = state.tombstones;
  if (!Array.isArray(tombs) || !tombs.length) return 0;
  // Inline for the same reason dedupeIds inlines its specs: Store.load() runs at
  // top level, before sync.jsx (and MERGED_COLLECTIONS) exists.
  const colls = ['properties', 'transactions', 'tenants', 'rentLedger', 'contractors',
    'refis', 'exchanges', 'leads', 'offers', 'reminders', 'maintenance', 'webAccounts',
    'spendLog', 'employees', 'timeOff'];
  const live = {};
  for (const coll of colls) {
    if (!Array.isArray(state[coll])) continue;
    const m = new Map();
    state[coll].forEach(r => { if (r && r.id != null) m.set(String(r.id), String(r.updatedAt || '')); });
    live[coll] = m;
  }
  const kept = tombs.filter(t => {
    const m = live[t.coll];
    if (!m) return true;
    const rowAt = m.get(String(t.id));
    if (rowAt === undefined) return true;             // record really is gone
    return String(t.at || '') > rowAt;                // delete newer than record: still valid
  });
  if (kept.length === tombs.length) return 0;
  const n = tombs.length - kept.length;
  state.tombstones = kept;
  return n;
}

function idRepairLog(state) { return ((state || {})._idRepairs || []); }
Object.assign(window, { collapseDuplicateRecords, clearContradictedTombstones });

function setUI(patch) {
  Store.update(s => Object.assign(s.uiState, patch));
}

// ─── Contractor mutations ───
function addContractor(c) {
  Store.update(s => {
    const id = nextId(s.contractors, 'c', 100);
    s.contractors.push({ id, name: c.name, phone: c.phone || '', email: c.email || '',
      specialty: c.specialty || '', notes: c.notes || '',
      ytd: 0, jobs: 0, lastPaid: '', properties: [] });
  });
}
function updateContractor(id, patch) {
  Store.update(s => {
    const c = s.contractors.find(x => x.id === id);
    if (c) Object.assign(c, patch);
  });
}
function deleteContractor(id) {
  Store.update(s => {
    markDeleted(s, 'contractors', id);
    s.contractors = (s.contractors || []).filter(c => c.id !== id);
  });
}

// ─── Refi mutations ───
const REFI_STAGES = ['applied','appraisalScheduled','appraisalDone','closing','done'];
const REFI_STAGE_LABEL = {
  applied:'Applied', appraisalScheduled:'Appraisal scheduled',
  appraisalDone:'Appraisal done', closing:'Closing', done:'Done',
};
function updateRefi(id, patch) {
  Store.update(s => {
    const r = s.refis.find(x => x.id === id);
    if (r) Object.assign(r, patch);
  });
}
function addRefi(refi) {
  Store.update(s => {
    const id = nextId(s.refis, 'rf', 100);
    s.refis.push({ id, status: 'applied', applicationDate: s.today, ...refi });
  });
}
function deleteRefi(id) {
  Store.update(s => {
    markDeleted(s, 'refis', id);
    s.refis = s.refis.filter(r => r.id !== id);
  });
}

// ─── Exchange mutations ───
function getExchange(id) { return Store.state.exchanges.find(e => e.id === id); }
function updateExchange(id, patch) {
  Store.update(s => {
    const e = s.exchanges.find(x => x.id === id);
    if (e) Object.assign(e, patch);
  });
}

// ─── 1099 helpers ───
const ENTITY_LABEL = {
  unknown:     'Unknown',
  sole_prop:   'Sole proprietor',
  llc:         'LLC',
  scorp:       'S-corp',
  ccorp:       'C-corp',
  partnership: 'Partnership',
};
const ENTITY_OPTS = ['unknown','sole_prop','llc','scorp','partnership','ccorp'];

function ten99Status(c, year) {
  const history = (c.ten99History || []).find(h => h.taxYear === year);
  if (history && history.status === 'issued') return 'issued';
  if (c.paidByCardOnly) return 'exempt_card';
  if (c.isAttorney) {
    if ((c.ytd || 0) < 600) return 'not_required';
    if (!c.w9OnFile) return 'w9_missing';
    return 'ready';
  }
  if (c.entityType === 'scorp' || c.entityType === 'ccorp') return 'exempt_corp';
  if ((c.ytd || 0) < 600) return 'not_required';
  if (!c.w9OnFile) return 'w9_missing';
  return 'ready';
}
function ten99StatusLabel(s) {
  return ({
    'not_required': 'Not required',
    'exempt_corp':  'Exempt (corp)',
    'exempt_card':  'Exempt (card payments)',
    'w9_missing':   'W-9 missing',
    'ready':        'Ready to issue',
    'issued':       'Issued',
  })[s] || s;
}
function ten99StatusTone(s) {
  return ({
    'not_required': 'ghost',
    'exempt_corp':  'ghost',
    'exempt_card':  'ghost',
    'w9_missing':   'brick',
    'ready':        'ochre',
    'issued':       'sage',
  })[s] || 'ghost';
}
function markTen99Issued(contractorId, year, issuedDate) {
  Store.update(s => {
    const c = s.contractors.find(x => x.id === contractorId);
    if (!c) return;
    c.ten99History = c.ten99History || [];
    const existing = c.ten99History.find(h => h.taxYear === year);
    if (existing) {
      existing.status = 'issued';
      existing.issuedDate = issuedDate;
      existing.amountReported = c.ytd;
    } else {
      c.ten99History.push({ taxYear: year, status: 'issued', issuedDate, amountReported: c.ytd });
    }
  });
}
function unmarkTen99Issued(contractorId, year) {
  Store.update(s => {
    const c = s.contractors.find(x => x.id === contractorId);
    if (!c) return;
    c.ten99History = (c.ten99History || []).filter(h => h.taxYear !== year);
  });
}

Object.assign(window, {
  ENTITY_LABEL, ENTITY_OPTS,
  ten99Status, ten99StatusLabel, ten99StatusTone,
  markTen99Issued, unmarkTen99Issued,
});

function addMonthsISO(iso, n) {
  if (!iso) return null;
  const d = new Date(iso + 'T12:00:00');
  const day = d.getDate();
  // Clamp to the end of the target month instead of letting the date overflow.
  // setMonth alone turns Jan 31 + 3 months into May 1, so a quarterly task due on
  // the 31st drifted a day every cycle and a Feb 29 lease end became Mar 1.
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  const lastDay = new Date(Date.UTC(d.getFullYear(), d.getMonth() + 1, 0)).getUTCDate();
  d.setDate(Math.min(day, lastDay));
  return d.toISOString().slice(0,10);
}

// ─── Property mutations ───
function updateProperty(propId, patch) {
  let found = false;
  Store.update(s => {
    const p = s.properties.find(x => x.id === propId);
    if (p) { Object.assign(p, patch); found = true; }
  });
  // Editing a property that is no longer in this device's copy (deleted on another
  // machine, or an id that changed under a sync) wrote nothing and said nothing.
  if (!found) Store.warn('That property is no longer in this copy of the data — your changes were not saved. Sync, reopen it, and re-enter them.');
}

// Permanently remove a property and cascade-clean its dependents. Transactions
// are kept but untagged (their project pointer is cleared) so financial history
// stays intact; the orphan check won't fire because the tag is removed.
function deleteProperty(propId) {
  Store.update(s => {
    const prop = s.properties.find(x => x.id === propId);
    if (!prop) return;
    const addr = (prop.address || '').toLowerCase().trim();
    const tenantIds = new Set((s.tenants || []).filter(t => t.propertyId === propId).map(t => t.id));
    markDeleted(s, 'properties', propId);
    (s.tenants || []).forEach(t => { if (t.propertyId === propId) markDeleted(s, 'tenants', t.id); });
    (s.offers || []).forEach(o => { if (o.propertyId === propId) markDeleted(s, 'offers', o.id); });
    (s.rentLedger || []).forEach(r => { if (r.propertyId === propId) markDeleted(s, 'rentLedger', r.id); });
    s.properties = s.properties.filter(x => x.id !== propId);
    s.tenants    = (s.tenants || []).filter(t => t.propertyId !== propId);
    s.offers     = (s.offers || []).filter(o => o.propertyId !== propId);
    (s.leads || []).forEach(l => { if (l.propertyId === propId) markDeleted(s, 'leads', l.id); });
    (s.rentLedger || []).forEach(r => { if (tenantIds.has(r.tenantId)) markDeleted(s, 'rentLedger', r.id); });
    (s.refis || []).forEach(r => { if (r.propertyId === propId) markDeleted(s, 'refis', r.id); });
    s.leads      = (s.leads || []).filter(l => l.propertyId !== propId);
    s.rentLedger = (s.rentLedger || []).filter(r => !tenantIds.has(r.tenantId));
    s.refis      = (s.refis || []).filter(r => r.propertyId !== propId);
    (s.transactions || []).forEach(t => {
      if ((t.project || '').toLowerCase().trim() === addr) t.project = '';
      if (t.splits) t.splits.forEach(sp => { if ((sp.project || '').toLowerCase().trim() === addr) sp.project = ''; });
    });
    if (s.uiState && s.uiState.selectedPropertyId === propId) s.uiState.selectedPropertyId = null;
  });
}

// ─── Lead mutations ───
function getLeadsForProperty(propId) {
  return (Store.state.leads || []).filter(l => l.propertyId === propId)
    .sort((a,b) => String(b.date||'').localeCompare(String(a.date||'')));
}
function addLead(lead) {
  Store.update(s => {
    s.leads = s.leads || [];
    const id = nextId(s.leads, 'ld', 100);
    s.leads.push({ id, ...lead });
  });
}
function updateLead(id, patch) {
  Store.update(s => {
    const l = (s.leads || []).find(x => x.id === id);
    if (l) Object.assign(l, patch);
  });
}
function deleteLead(id) {
  Store.update(s => {
    markDeleted(s, 'leads', id);
    s.leads = (s.leads || []).filter(l => l.id !== id);
  });
}
const LEAD_STATUS = ['new', 'showing-scheduled', 'showing-done', 'application-pending', 'lost', 'leased'];
const LEAD_STATUS_LABEL = {
  'new': 'New',
  'showing-scheduled': 'Showing scheduled',
  'showing-done': 'Showing done',
  'application-pending': 'Application pending',
  'lost': 'Lost',
  'leased': 'Leased',
};
const LEAD_STATUS_TONE = {
  'new': 'blue',
  'showing-scheduled': 'ochre',
  'showing-done': 'tan',
  'application-pending': 'ochre',
  'lost': 'ghost',
  'leased': 'sage',
};

// ─── Maintenance log + reminders ───
// Per-property upkeep: a log of work done/requested, and scheduled reminders
// (one-off or recurring — e.g. quarterly inspections).
const MAINT_CATEGORIES = ['Inspection', 'Repair', 'Turnover', 'Preventive', 'Appliance', 'Landscaping', 'Pest control', 'Other'];
const MAINT_STATUS = ['open', 'scheduled', 'done'];
const MAINT_STATUS_LABEL = { open: 'Open', scheduled: 'Scheduled', done: 'Done' };
const MAINT_STATUS_TONE = { open: 'ochre', scheduled: 'blue', done: 'sage' };

// Recurrence cadence → months between occurrences. 'none' = one-off.
const RECURRENCE = ['none', 'monthly', 'quarterly', 'semiannual', 'annual'];
const RECURRENCE_MONTHS = { none: 0, monthly: 1, quarterly: 3, semiannual: 6, annual: 12 };
const RECURRENCE_LABEL = { none: 'One-time', monthly: 'Monthly', quarterly: 'Quarterly', semiannual: 'Every 6 months', annual: 'Annual' };

function getMaintenanceForProperty(propId) {
  return (Store.state.maintenance || []).filter(m => m.propertyId === propId)
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
}
function addMaintenance(rec) {
  Store.update(s => {
    s.maintenance = s.maintenance || [];
    const id = nextId(s.maintenance, 'mt', 101);
    s.maintenance.push({ id, status: 'open', ...rec });
  });
  if (!rec || !rec.date) Store.warn('Work log saved without a date — it will not appear on the Calendar until you set one.');
}
function updateMaintenance(id, patch) {
  let found = false;
  Store.update(s => {
    const m = (s.maintenance || []).find(x => x.id === id);
    if (m) { Object.assign(m, patch); found = true; }
  });
  if (!found) Store.warn('That work log no longer exists here — your change was not saved. Sync and try again.');
}
function deleteMaintenance(id) {
  Store.update(s => { markDeleted(s, 'maintenance', id); s.maintenance = (s.maintenance || []).filter(m => m.id !== id); });
}

function getRemindersForProperty(propId) {
  return (Store.state.reminders || []).filter(r => r.propertyId === propId)
    .sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || ''));
}
function addReminder(rec) {
  Store.update(s => {
    s.reminders = s.reminders || [];
    const id = nextId(s.reminders, 'rm', 101);
    s.reminders.push({ id, recurrence: 'none', done: false, lastDone: null, priority: 'normal', checklist: [], ...rec });
  });
  // A task with no due date is legal but invisible — the calendar has nowhere to put
  // it, which for years looked exactly like a task that failed to save.
  if (!rec || !rec.dueDate) Store.warn('Task saved without a due date — it will not appear on the Calendar until you set one.');
}
function updateReminder(id, patch) {
  let found = false;
  Store.update(s => {
    const r = (s.reminders || []).find(x => x.id === id);
    if (r) { Object.assign(r, patch); found = true; }
  });
  if (!found) Store.warn('That task no longer exists here — your change was not saved. Sync and try again.');
}
function deleteReminder(id) {
  Store.update(s => { markDeleted(s, 'reminders', id); s.reminders = (s.reminders || []).filter(r => r.id !== id); });
}
// Mark a reminder complete. One-off → done. Recurring → log lastDone and roll the
// due date forward by its cadence (skipping past any missed cycles so it lands in the future).
function completeReminder(id) {
  let found = false;
  Store.update(s => {
    const r = (s.reminders || []).find(x => x.id === id);
    if (!r) return;
    found = true;
    const today = TODAY();
    r.lastDone = today;
    const months = RECURRENCE_MONTHS[r.recurrence] || 0;
    if (!months) { r.done = true; return; }
    let next = addMonthsISO(r.dueDate || today, months);
    let guard = 0;
    while (next && next <= today && guard < 60) { next = addMonthsISO(next, months); guard++; }
    r.dueDate = next;
    r.done = false;
  });
  if (!found) Store.warn('That task no longer exists here — nothing was marked complete.');
}
// All open reminders due within `withinDays` (includes overdue back to -daysPast).
// A task with no property is a real task ("General"); requiring one here silently
// hid every general task from the dashboard.
function getUpcomingReminders(withinDays = 14, daysPast = 30) {
  const today = TODAY();
  return (Store.state.reminders || [])
    .filter(r => !r.done && r.dueDate)
    .map(r => ({ reminder: r, property: getProperty(r.propertyId) || null, days: daysBetween(today, r.dueDate) }))
    .filter(x => x.days != null && x.days <= withinDays && x.days >= -daysPast)
    .sort((a, b) => a.reminder.dueDate.localeCompare(b.reminder.dueDate));
}


// ─── Transaction splits ───
function splitTransaction(txId, splits) {
  // splits: [{ project, amount, category }]
  Store.update(s => {
    const t = s.transactions.find(x => x.id === txId);
    if (!t) return;
    t.splits = splits.map(p => ({ project: p.project, amount: p.amount, category: p.category || '', bucket: p.bucket || '' }));
    t.project = 'multiple';
    // Compose category as 'multiple' if splits use different cats; else single category
    const cats = new Set(t.splits.map(s => s.category).filter(Boolean));
    if (cats.size === 1) t.category = [...cats][0];
    else t.category = 'multiple';
  });
}
function clearSplit(txId) {
  Store.update(s => {
    const t = s.transactions.find(x => x.id === txId);
    if (!t) return;
    delete t.splits;
  });
}
function txSplitsForProperty(propAddr) {
  // Returns transaction slices: { tx, amount, category } where the property matches a split
  const out = [];
  for (const t of Store.state.transactions) {
    if (!t.splits) continue;
    for (const sp of t.splits) {
      if ((sp.project || '').toLowerCase().trim() === (propAddr || '').toLowerCase().trim()) {
        out.push({ tx: t, amount: sp.amount, category: sp.category });
      }
    }
  }
  return out;
}

// ─── Rent ledger ↔ transaction linking ───
function linkLedgerToTransaction(ledgerId, txId) {
  Store.update(s => {
    const r = s.rentLedger.find(x => x.id === ledgerId);
    if (!r) return;
    r.noAutoMatch = false;
    r.linkedTxIds = r.linkedTxIds || (r.linkedTxId ? [r.linkedTxId] : []);
    if (!r.linkedTxIds.includes(txId)) r.linkedTxIds.push(txId);
    r.linkedTxId = r.linkedTxIds[0];
  });
}
// Why didn't a rental-income transaction land on this charge? Re-runs the auto-match
// gates over every income transaction in the row's month and reports what failed, so a
// payment that "didn't show up" is explainable instead of invisible.
function explainRentMatch(row) {
  const s = Store.state;
  const out = { blocked: null, linked: [], nearMisses: [] };
  if (!row) return out;
  if (row.noAutoMatch) out.blocked = 'This row was unmarked, so auto-matching is off until you link a payment or record one by hand.';
  else if (row.reducedCharge) out.blocked = 'Settled at an accepted lower rate — manual settlement wins over auto-matching.';
  const prop = (s.properties || []).find(p => p.id === row.propertyId);
  const tenant = (s.tenants || []).find(t => t.id === row.tenantId);
  const linkedIds = (row.linkedTxIds && row.linkedTxIds.length) ? row.linkedTxIds : (row.linkedTxId ? [row.linkedTxId] : []);
  out.linked = linkedIds.map(id => (s.transactions || []).find(t => t.id === id)).filter(Boolean);
  if (!prop) { out.blocked = out.blocked || 'This charge has no property attached.'; return out; }
  const addrLower = (prop.address || '').toLowerCase().trim();
  const addrShort = addrLower.split(',')[0].replace(/\s*#\w+\s*$/, '').trim();
  const firstName = tenant && tenant.name ? tenant.name.split(' ')[0].toLowerCase() : '';
  const activeOnProp = (s.tenants || []).filter(t => t.propertyId === row.propertyId && t.status === 'active').length;
  const taggedToProp = pj => { const pl = (pj || '').toLowerCase().trim(); return !!pl && (pl === addrLower || pl.includes(addrShort) || addrLower.includes(pl)); };
  const claimedBy = new Map();
  (s.rentLedger || []).forEach(r => {
    if (r.id === row.id) return;
    const ids = (r.linkedTxIds && r.linkedTxIds.length) ? r.linkedTxIds : (r.linkedTxId ? [r.linkedTxId] : []);
    ids.forEach(id => claimedBy.set(id, r));
  });
  const monthStart = row.month + '-01';
  const monthEnd = addMonthsISO(monthStart, 1);
  const nearMonthStart = addMonthsISO(monthStart, -1);
  const nearMonthEnd = addMonthsISO(monthStart, 2);
  for (const tx of (s.transactions || [])) {
    if (linkedIds.includes(tx.id)) continue;
    if (!(tx.amount > 0 || (tx.splits || []).some(sp => sp.amount > 0))) continue;
    if (!tx.date || tx.date < nearMonthStart || tx.date >= nearMonthEnd) continue;
    const sliceAmt = (tx.splits || []).filter(sp => taggedToProp(sp.project) && sp.amount > 0).reduce((a, sp) => a + sp.amount, 0);
    const propOk = taggedToProp(tx.project) || sliceAmt > 0;
    const catSrc = sliceAmt > 0 ? ((tx.splits || []).find(sp => taggedToProp(sp.project))?.category || tx.category) : tx.category;
    const catOk = /rent/i.test(catSrc || '');
    const monthOk = tx.date >= monthStart && tx.date < monthEnd;
    const nameOk = !(activeOnProp > 1 && firstName) || (tx.desc || '').toLowerCase().includes(firstName);
    const claimed = claimedBy.get(tx.id);
    const reasons = [];
    if (!propOk) reasons.push('not tagged to ' + (prop.address || 'this property').split(',')[0]);
    if (!catOk) reasons.push('category "' + (catSrc || 'none') + '" isn\u2019t a Rental category');
    if (!monthOk) reasons.push('dated ' + tx.date + ', outside ' + row.month);
    if (!nameOk) reasons.push('several tenants at this property and the description doesn\u2019t name ' + (tenant?.name || 'the tenant'));
    if (claimed) reasons.push('already applied to another charge (' + claimed.month + ')');
    if (reasons.length === 0) continue; // would have matched; reconcile will pick it up
    if (!propOk && !catOk && !monthOk) continue; // unrelated transaction, don't list it
    const amt = sliceAmt || tx.amount;
    // A transaction far larger than the charge (sale proceeds, refi funding) is never
    // this month's rent — keep it out so it can't be one-clicked onto a rent row.
    if (row.charge > 0 && amt > row.charge * 3) continue;
    out.nearMisses.push({ tx, amount: amt, reasons, claimedBy: claimed || null });
  }
  out.nearMisses.sort((a, b) => a.reasons.length - b.reasons.length || Math.abs(a.amount - row.charge) - Math.abs(b.amount - row.charge));
  out.nearMisses = out.nearMisses.slice(0, 6);
  return out;
}

function findMatchingTxForLedger(ledger) {
  // Find recent transactions in the same/adjacent month with positive amount roughly matching
  const t = Store.state.tenants.find(x => x.id === ledger.tenantId);
  if (!t) return [];
  const monthStart = ledger.month + '-01';
  return Store.state.transactions
    .filter(tx => tx.amount > 0)
    .filter(tx => tx.date >= monthStart && tx.date <= addMonthsISO(monthStart, 1))
    .map(tx => {
      let score = 0;
      // Amount match
      if (Math.abs(tx.amount - ledger.charge) < 1) score += 50;
      else if (Math.abs(tx.amount - ledger.charge) < 50) score += 20;
      // Name in description
      const txDesc = String(tx.desc || '').toLowerCase();
      if (t.name && txDesc.includes(String(t.name).split(' ')[0].toLowerCase())) score += 40;
      if (t.name && txDesc.includes(String(t.name).toLowerCase())) score += 30;
      // Section 8 deposits
      if (t.source === 'Section 8' && /hcv|charlottha/i.test(String(tx.desc || ''))) score += 25;
      // TurboTenant
      if (t.source === 'TurboTenant' && /turbotenant/i.test(tx.desc)) score += 25;
      return { tx, score };
    })
    .filter(x => x.score > 0)
    .sort((a,b) => b.score - a.score)
    .slice(0, 8);
}

// ─── Duplicate detection ───
function isDuplicateTransaction(date, amount, desc) {
  return Store.state.transactions.some(t =>
    t.date === date && Math.abs(t.amount - amount) < 0.01 && t.desc === desc
  );
}

// ─── Add tenant ───
function addTenant(tenantData, startLedger = true) {
  Store.update(s => {
    const id = nextId(s.tenants, 'tn', 100);
    s.tenants.push({ id, status: 'active', ...tenantData });
    if (startLedger && tenantData.moveIn && tenantData.rent > 0) {
      // Generate ledger entries from moveIn month through current month, all as upcoming
      const start = tenantData.moveIn.slice(0,7);
      const cur = s.today.slice(0,7);
      let m = start;
      while (m <= cur) {
        s.rentLedger.push({
          // Device-tagged: see commitImportRows. RentLedger is a synced list keyed
          // by this id, so an untagged local-max counter lets two machines mint the
          // same ledger row id and overwrite each other's rent charges.
          id: nextId(s.rentLedger, 'r', 1), tenantId: id, propertyId: tenantData.propertyId,
          month: m, charge: tenantData.rent, paid: 0, paidOn: null,
          // Same rule ensureLedgerForMonth uses: past months post as Late, the
          // current/future month as Due. This used to write 'paid' for EVERY month
          // (both arms of the ternary said 'paid') while paid stayed 0 — so starting a
          // lease marked every month back to move-in as collected, and the rent owed
          // never appeared on the rent roll or in "Owed today".
          source: tenantData.source, status: rentStatusFor(m, Store.state.today), linkedTxId: null,
        });
        // Increment month
        const d = new Date(m + '-01T12:00:00'); d.setMonth(d.getMonth() + 1);
        m = d.toISOString().slice(0,7);
      }
    }
    // Retire any prior tenant still on this property — a new lease means the old
    // occupant (placeholder vacant/prep, or a still-active tenant) has moved on.
    s.tenants.forEach(x => {
      if (x.propertyId === tenantData.propertyId && x.id !== id && x.status !== 'past') {
        x.status = 'past';
        if (!x.moveOut) x.moveOut = tenantData.moveIn || s.today;
      }
    });
  });
}

// ─── Move out a tenant — retire the lease and record the deposit disposition ───
function moveOutTenant(tenantId, opts = {}) {
  Store.update(s => {
    const t = s.tenants.find(x => x.id === tenantId);
    if (!t) return;
    const date = opts.moveOut || s.today;
    t.status = 'past';
    t.moveOut = date;
    if (!t.leaseEnd || date < t.leaseEnd) t.leaseEnd = date;
    t.depositReturn = {
      depositOnFile: opts.depositOnFile != null ? opts.depositOnFile : (t.deposit || 0),
      refunded: opts.refunded || 0,
      withheld: opts.withheld || 0,
      reason: opts.reason || '',
      settledOn: date,
    };
    if (opts.note != null && opts.note !== '') t.notes = opts.note;
    // Drop unpaid future rent charges past the move-out month so the rent roll
    // doesn't keep billing a unit nobody lives in. Paid history is untouched.
    if (opts.dropFutureCharges !== false) {
      const moMonth = date.slice(0, 7);
      (s.rentLedger || []).forEach(r => {
        if (r.tenantId === tenantId && r.month > moMonth && (r.paid || 0) === 0) markDeleted(s, 'rentLedger', r.id);
      });
      s.rentLedger = (s.rentLedger || []).filter(r =>
        !(r.tenantId === tenantId && r.month > moMonth && (r.paid || 0) === 0));
    }
  });
}

// ─── Edit a past tenant's move-out date / deposit settlement (no ledger changes) ───
function updateDepositSettlement(tenantId, opts = {}) {
  Store.update(s => {
    const t = s.tenants.find(x => x.id === tenantId);
    if (!t) return;
    if (opts.moveOut) {
      t.moveOut = opts.moveOut;
      if (!t.leaseEnd || opts.moveOut < t.leaseEnd) t.leaseEnd = opts.moveOut;
    }
    t.depositReturn = {
      ...(t.depositReturn || {}),
      depositOnFile: opts.depositOnFile != null ? opts.depositOnFile : (t.depositReturn?.depositOnFile || t.deposit || 0),
      refunded: opts.refunded != null ? opts.refunded : (t.depositReturn?.refunded || 0),
      withheld: opts.withheld != null ? opts.withheld : (t.depositReturn?.withheld || 0),
      reason: opts.reason != null ? opts.reason : (t.depositReturn?.reason || ''),
      settledOn: opts.moveOut || t.moveOut || t.depositReturn?.settledOn,
    };
    if (opts.note != null && opts.note !== '') t.notes = opts.note;
  });
}

// ─── Update tenant (edit lease / contact / Section 8 details) ───
function updateTenant(tenantId, patch) {
  Store.update(s => {
    const t = s.tenants.find(x => x.id === tenantId);
    if (!t) return;
    const oldRent = t.rent;
    Object.assign(t, patch);
    // If rent changed, keep current/upcoming unpaid ledger charges in step.
    if (patch.rent != null && patch.rent !== oldRent) {
      const cur = s.today.slice(0, 7);
      (s.rentLedger || []).forEach(r => {
        if (r.tenantId === tenantId && r.month >= cur && (r.paid || 0) === 0) r.charge = patch.rent;
      });
    }
    if (patch.source) {
      (s.rentLedger || []).forEach(r => {
        if (r.tenantId === tenantId && r.month >= s.today.slice(0, 7) && (r.paid || 0) === 0) r.source = patch.source;
      });
    }
  });
}

// ─── Add property ───
function addProperty(propData) {
  let newId;
  Store.update(s => {
    newId = nextId(s.properties, 'p', 1000);
    const today = s.today;
    const code = propData.statusCode || 'A';
    s.properties.push({
      id: newId,
      address: propData.address,
      type: propData.type || 'Wholesale',
      status: STAGE_LABEL_MAP[code] || (code + ' - Coming Soon'),
      statusCode: code,
      city: propData.city || '',
      county: propData.county || '',
      state: propData.state || 'NC',
      zip: propData.zip || '',
      assigned: propData.assigned || '',
      loanType: propData.loanType || '',
      lockbox: '',
      // ── Under contract, buy side (mirrors the capture-hub "to buy" card) ──
      ddDate: propData.ddDate || null,
      signingDate: propData.signingDate || null,
      closingTime: propData.closingTime || null,
      contractDate: propData.signingDate || null,
      purchaseDate: null,
      purchasePrice: propData.purchasePrice || null,
      purchaseFees: null, purchaseCredits: null, purchaseLoan: null,
      purchaseFeeItems: [], saleFeeItems: [],
      acqEarnest: propData.acqEarnest || null, acqDDFee: propData.acqDDFee || null, acqExchangeFunds: null,
      cashToClose: null, cashReceivedAtClose: null, otherFees: null,
      // ── Listing / sell side, empty until those stages ──
      listPrice: null, listDate: null, listingAgent: null, listingNotes: null,
      salesDate: null, salesPrice: null, salesFees: null, salesCredits: null, salesLoanPayoff: null,
      saleDDCollected: null, saleEarnest: null, saleCreditsReceived: null,
      buyerDDDate: null, saleSigningDate: null, saleSigningTime: null,
      expectedCloseDate: null, saleAttorney: '', attorney: '', attorneyContact: '',
      financingType: propData.financingType || '', failedReason: null, rentalCarrying: null,
      rehab: null, rehabFunds: propData.rehabFunds || null, rehabDraws: null,
      interest: null, atmoreLoanPayoff: null, atmoreLoanPrincipal: null, exchangeFunds: null, interestCredit: null, grossProfit: null,
      notes: propData.notes || '',
      hoaName: '', hoaWebsite: '', hoaUser: '', hoaPass: '',
      vestingLLC: propData.vestingLLC || 'Atmore Properties LLC',
      driveUrl: propData.driveUrl || '',
      insurance: null, loanDetail: null, taxes: null,
      stageHistory: [{ from: null, to: code, at: today, note: 'Added via app', by: 'user' }],
    });
  });
  return newId;
}

// ─── Add HOA ───
function addHOA(hoaData) {
  Store.update(s => {
    const id = nextId(s.hoas, 'h', 100);
    s.hoas.push({
      id, propertyId: hoaData.propertyId,
      name: hoaData.name || '',
      website: hoaData.website || '',
      username: hoaData.username || '',
      password: hoaData.password || '',
      lastVerified: hoaData.lastVerified || Store.state.today,
    });
  });
}
function updateHOA(id, patch) {
  Store.update(s => {
    const h = s.hoas.find(x => x.id === id);
    if (h) Object.assign(h, patch);
  });
}
function deleteHOA(id) {
  Store.update(s => { markDeleted(s, 'hoas', id); s.hoas = s.hoas.filter(h => h.id !== id); });
}

Object.assign(window, {
  splitTransaction, clearSplit, txSplitsForProperty,
  linkLedgerToTransaction, findMatchingTxForLedger, explainRentMatch,
  isDuplicateTransaction,
  addTenant, updateTenant, moveOutTenant, updateDepositSettlement, addProperty, addHOA, updateHOA, deleteHOA,
});

// ─── Bulk transaction tag mutation ───
function bulkTagTransactions(ids, fields) {
  Store.update(s => {
    const idSet = new Set(ids);
    s.transactions = s.transactions.map(t => idSet.has(t.id) ? { ...t, ...fields } : t);
  });
}
function bulkDeleteTransactions(ids) {
  Store.update(s => {
    const idSet = new Set(ids);
    idSet.forEach(id => markDeleted(s, 'transactions', id));
    s.transactions = s.transactions.filter(t => !idSet.has(t.id));
  });
}

Object.assign(window, {
  updateProperty, deleteProperty,
  getLeadsForProperty, addLead, updateLead, deleteLead,
  LEAD_STATUS, LEAD_STATUS_LABEL, LEAD_STATUS_TONE,
  getMaintenanceForProperty, addMaintenance, updateMaintenance, deleteMaintenance,
  getRemindersForProperty, addReminder, updateReminder, deleteReminder, completeReminder, getUpcomingReminders,
  MAINT_CATEGORIES, MAINT_STATUS, MAINT_STATUS_LABEL, MAINT_STATUS_TONE,
  RECURRENCE, RECURRENCE_MONTHS, RECURRENCE_LABEL,
  bulkTagTransactions, bulkDeleteTransactions,
  addMonthsISO,
});

// ─── Offers (sale-side: offers RECEIVED on properties we're selling) ───
const OFFER_STATUS = ['received', 'countered', 'accepted', 'rejected', 'withdrawn', 'expired'];
const OFFER_STATUS_LABEL = {
  received: 'Received', countered: 'Countered', accepted: 'Accepted',
  rejected: 'Rejected', withdrawn: 'Withdrawn', expired: 'Expired',
};
const OFFER_STATUS_TONE = {
  received: 'blue', countered: 'ochre', accepted: 'sage',
  rejected: 'ghost', withdrawn: 'ghost', expired: 'ghost',
};
const FINANCING_TYPES = ['Cash', 'Conventional', 'FHA', 'VA', 'USDA', 'Hard money', 'Seller finance', 'Other'];
const CONTINGENCY_TYPES = ['Inspection', 'Appraisal', 'Financing', 'Home sale'];
// Itemized seller concessions — each is a dollar amount the seller gives up
const CONCESSION_FIELDS = [
  { key: 'closingCost',  label: 'Closing-cost credit' },
  { key: 'repairCredit', label: 'Repair credit' },
  { key: 'homeWarranty', label: 'Home warranty' },
  { key: 'rateBuydown',  label: 'Rate buydown' },
  { key: 'other',        label: 'Other credit' },
];
// Sale-side stages where Offers tab is relevant
const SALE_SIDE_STAGES = ['E', 'F', 'G', 'H', 'I'];

function emptyConcessions() {
  return { closingCost: 0, repairCredit: 0, homeWarranty: 0, rateBuydown: 0, other: 0 };
}
function offerTotalConcessions(o) {
  const c = o.concessions || {};
  return CONCESSION_FIELDS.reduce((a, f) => a + (Number(c[f.key]) || 0), 0);
}
// The number that actually matters: what lands in the seller's pocket
function offerNetToSeller(o) {
  return (Number(o.offerPrice) || 0) - offerTotalConcessions(o) - (Number(o.closingCosts) || 0);
}
const OFFER_ACTIVE = ['received', 'countered', 'accepted'];
function isOfferActive(o) { return OFFER_ACTIVE.includes(o.status); }

function getOffersForProperty(propId) {
  return (Store.state.offers || []).filter(o => o.propertyId === propId)
    .sort((a, b) => offerNetToSeller(b) - offerNetToSeller(a));
}
function bestNetForProperty(propId) {
  const active = (Store.state.offers || []).filter(o => o.propertyId === propId && isOfferActive(o));
  if (active.length === 0) return null;
  return Math.max(...active.map(offerNetToSeller));
}
function activeOfferCount(propId) {
  return (Store.state.offers || []).filter(o => o.propertyId === propId && isOfferActive(o)).length;
}
function addOffer(offer) {
  Store.update(s => {
    s.offers = s.offers || [];
    const id = nextId(s.offers, 'of', 101);
    s.offers.push({ id, concessions: emptyConcessions(), contingencies: [], ...offer });
  });
}
function updateOffer(id, patch) {
  Store.update(s => {
    const o = (s.offers || []).find(x => x.id === id);
    if (o) Object.assign(o, patch);
  });
}
function deleteOffer(id) {
  Store.update(s => { markDeleted(s, 'offers', id); s.offers = (s.offers || []).filter(o => o.id !== id); });
}
// Accepting an offer can roll the property to Under Contract.
// Other open offers are LEFT as backups (decline them manually if you want).
// Optionally persists a `patch` of edits in the SAME mutation (one render, not two).
function acceptOffer(id, { patch = null, advanceToUnderContract = false } = {}) {
  Store.update(s => {
    const o = (s.offers || []).find(x => x.id === id);
    if (!o) return;
    if (patch) Object.assign(o, patch);
    o.status = 'accepted';
  });
  if (advanceToUnderContract) {
    const o = (Store.state.offers || []).find(x => x.id === id);
    if (o) {
      const p = getProperty(o.propertyId);
      if (p && p.statusCode !== 'G') {
        // Push the accepted terms onto the property first, so the Under Contract
        // popover and close-out prefill match what was entered on the offer.
        Store.update(st => {
          const prop = st.properties.find(x => x.id === o.propertyId);
          const off = (st.offers || []).find(x => x.id === id);
          applyOfferToProperty(prop, off, st.today);
        });
        changeStage(o.propertyId, 'G', { note: `Accepted offer from ${o.buyer || 'buyer'}`, by: 'offers' });
      }
    }
  }
}

// Copy an accepted offer's terms onto the property's sale-side contract fields —
// the ones the Under Contract popover and the close-out dialog read. Called from
// BOTH goUnderContract and acceptOffer so the two paths agree.
function applyOfferToProperty(p, offer, today) {
  if (!p || !offer) return;
  if (offer.offerPrice != null) p.salesPrice = offer.offerPrice;
  const concTotal = offerTotalConcessions(offer);
  if (concTotal > 0) p.salesCredits = concTotal;
  if (offer.earnestMoney != null) p.saleEarnest = Math.abs(offer.earnestMoney);
  if (offer.dueDiligenceFee != null) p.saleDDCollected = Math.abs(offer.dueDiligenceFee);
  if (offer.dueDiligenceDate) p.buyerDDDate = offer.dueDiligenceDate;
  else if (offer.dueDiligenceDays != null && today) {
    const d = new Date(today + 'T12:00:00');
    d.setDate(d.getDate() + Number(offer.dueDiligenceDays));
    p.buyerDDDate = d.toISOString().slice(0, 10);
  }
  if (offer.closeDate && !p.saleSigningDate) p.saleSigningDate = offer.closeDate;
  p.expectedCloseDate = null;   // retired: merged into saleSigningDate
  if (!p.contractDate && today) p.contractDate = today;
}

// Move a property to Under Contract from accepted terms. Ties the stage change
// to the offers system so net-to-seller math + the Offers tab stay in sync, and
// writes the contract/closing fields the close-out later prefills from.
//   opts: { offerId?, terms:{buyer,offerPrice,earnestMoney,financing,concessionsTotal,
//           closeDate,contingencies}, closing:{attorney,attorneyContact,buyerDDDate}, note }
function goUnderContract(propId, { offerId = null, terms = {}, closing = {}, note = '' } = {}) {
  const t = terms, c = closing;
  const concObj = { ...emptyConcessions(), other: Number(t.concessionsTotal) || 0 };
  Store.update(s => {
    s.offers = s.offers || [];
    let offer = offerId ? s.offers.find(o => o.id === offerId) : null;
    const offerFields = {
      buyer: t.buyer || (offer && offer.buyer) || 'Buyer',
      offerPrice: t.offerPrice != null && t.offerPrice !== '' ? Number(t.offerPrice) : (offer ? offer.offerPrice : null),
      earnestMoney: t.earnestMoney != null && t.earnestMoney !== '' ? Number(t.earnestMoney) : (offer ? offer.earnestMoney : null),
      dueDiligenceFee: t.dueDiligenceFee != null && t.dueDiligenceFee !== '' ? Number(t.dueDiligenceFee) : (offer ? offer.dueDiligenceFee : null),
      financing: t.financing || (offer && offer.financing) || 'Conventional',
      closeDate: t.closeDate || (offer && offer.closeDate) || '',
      contingencies: t.contingencies || (offer && offer.contingencies) || [],
      ddDeadline: c.buyerDDDate || (offer && offer.ddDeadline) || '',
    };
    // Concessions: keep the offer's itemized breakdown unless the user changed the
    // total (then store the new total as a single line so net-to-seller stays correct).
    if (offer) {
      const origTotal = offerTotalConcessions(offer);
      const newTotal = (t.concessionsTotal == null || t.concessionsTotal === '') ? null : Number(t.concessionsTotal);
      if (newTotal != null && newTotal !== origTotal) offerFields.concessions = concObj;
    } else if (t.concessionsTotal != null && t.concessionsTotal !== '') {
      offerFields.concessions = concObj;
    }
    if (offer) {
      Object.assign(offer, offerFields, { status: 'accepted' });
    } else {
      const id = nextId(s.offers, 'of', 101);
      offer = { id, propertyId: propId, date: s.today, status: 'accepted', closingCosts: null,
        concessions: emptyConcessions(), contingencies: [], ...offerFields };
      s.offers.push(offer);
    }
    // Property contract/closing fields (close-out prefills from salesPrice / salesCredits)
    const p = s.properties.find(x => x.id === propId);
    if (p) {
      applyOfferToProperty(p, offer, s.today);
      // Explicit closing entries from the dialog win over the offer's values.
      if (c.attorney) p.saleAttorney = c.attorney;
      if (c.attorneyContact) p.attorneyContact = c.attorneyContact;
      if (c.buyerDDDate) p.buyerDDDate = c.buyerDDDate;
      if (c.saleSigningDate) p.saleSigningDate = c.saleSigningDate;
      if (c.saleSigningTime) p.saleSigningTime = c.saleSigningTime;
      p.contractDate = s.today;
    }
  });
  changeStage(propId, 'G', { note: note || `Under contract — ${terms.buyer || 'buyer'}`, by: 'contract' });
}

// Offers still needing a response (received / countered), oldest first — for the dashboard
function offersAwaitingResponse() {
  const today = TODAY();
  return (Store.state.offers || [])
    .filter(o => o.status === 'received' || o.status === 'countered')
    .map(o => ({ offer: o, property: getProperty(o.propertyId), days: daysBetween(o.date, today) }))
    .filter(x => x.property)
    .sort((a, b) => b.days - a.days);
}

// Seed sample offers onto sale-side properties (gated once by _offersSeeded flag in load)
function seedOffers(s) {
  s.offers = [];
  const mkList = p => {
    const base = Math.abs(p.purchasePrice || 0);
    // Use 1.5× basis as a rough ARV; floor to a realistic house price for low-basis/wholesale rows
    return base > 60000 ? Math.round((base * 1.5) / 1000) * 1000 : 189000;
  };
  // Prefer On-Market, then Under-Contract, then Ready-to-List
  const order = { F: 0, G: 1, E: 2 };
  const candidates = s.properties
    .filter(p => p.statusCode in order)
    .sort((a, b) => order[a.statusCode] - order[b.statusCode]);
  let n = 100;
  const push = (o) => s.offers.push({ id: 'of' + (n++), contingencies: [], ...o });

  // First sale-side property: two competing offers — demonstrates net-to-seller ranking
  if (candidates[0]) {
    const p = candidates[0]; const list = mkList(p); p.listPrice = list;
    push({
      propertyId: p.id, date: '2026-05-22',
      buyer: 'Daniel & Rosa Vega', buyerAgent: 'Keller Williams — T. Brooks', agentContact: '704-555-0431',
      offerPrice: list, earnestMoney: 3000, financing: 'FHA', closeDate: '2026-07-15',
      status: 'countered',
      concessions: { closingCost: 7000, repairCredit: 1500, homeWarranty: 550, rateBuydown: 0, other: 0 },
      closingCosts: Math.round(list * 0.07), contingencies: ['Inspection', 'Appraisal', 'Financing'],
      notes: 'Full price on paper but leaning on us for closing help. Countered concessions down to ~$4k.',
    });
    push({
      propertyId: p.id, date: '2026-05-24',
      buyer: 'BlueDoor Capital LLC', buyerAgent: '(unrepresented)', agentContact: 'acq@bluedoorcap.example',
      offerPrice: list - 12000, earnestMoney: 10000, financing: 'Cash', closeDate: '2026-06-12',
      status: 'received',
      concessions: emptyConcessions(),
      closingCosts: Math.round((list - 12000) * 0.05), contingencies: [],
      notes: 'Cash, 14-day close, waiving inspection. Lower headline price but clean and fast.',
    });
  }
  // Second sale-side property: a single offer
  if (candidates[1]) {
    const p = candidates[1]; const list = mkList(p); p.listPrice = list;
    push({
      propertyId: p.id, date: '2026-05-20',
      buyer: 'Marcus Allen', buyerAgent: 'Redfin — S. Kim', agentContact: '980-555-0177',
      offerPrice: list - 5000, earnestMoney: 4000, financing: 'Conventional', closeDate: '2026-07-01',
      status: 'received',
      concessions: { closingCost: 5000, repairCredit: 0, homeWarranty: 0, rateBuydown: 3000, other: 0 },
      closingCosts: Math.round((list - 5000) * 0.07), contingencies: ['Inspection', 'Appraisal', 'Financing'],
      notes: 'Asking for a 2-1 rate buydown. Strong pre-approval letter attached.',
    });
  }
}

Object.assign(window, {
  OFFER_STATUS, OFFER_STATUS_LABEL, OFFER_STATUS_TONE,
  FINANCING_TYPES, CONTINGENCY_TYPES, CONCESSION_FIELDS, SALE_SIDE_STAGES,
  emptyConcessions, offerTotalConcessions, offerNetToSeller, isOfferActive,
  getOffersForProperty, bestNetForProperty, activeOfferCount,
  addOffer, updateOffer, deleteOffer, acceptOffer, offersAwaitingResponse, applyOfferToProperty,
  goUnderContract,
});

// ─── CSV export ───
function toCSV(rows, columns) {
  // columns: [{ key, label, fn?: (row) => string|number }]
  const esc = v => {
    if (v == null) return '';
    const s = typeof v === 'number' ? String(v) : String(v).replace(/"/g, '""');
    return /[",\n\r]/.test(s) ? '"' + s + '"' : s;
  };
  const head = columns.map(c => esc(c.label)).join(',');
  const body = rows.map(r => columns.map(c => esc(c.fn ? c.fn(r) : r[c.key])).join(',')).join('\n');
  return head + '\n' + body;
}
function downloadCSV(filename, rows, columns) {
  const csv = toCSV(rows, columns);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ─── Backup / restore ───
function downloadBackup() {
  const json = JSON.stringify({ _v: 10, exportedAt: new Date().toISOString(), data: Store.state }, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `atmore-ops-backup-${TODAY()}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
function restoreBackup(jsonText) {
  const parsed = JSON.parse(jsonText);
  if (!parsed.data || !parsed.data.properties) throw new Error('Not a valid Atmore backup file');
  Store.state = Store.ensureShape(parsed.data);
  Store.save();
  Store.notify();
}

// ─── Vacancy analysis ───
function getVacancyReport(year) {
  // For each property that's ever been a rental, compute vacant days in the year
  const yearStart = year + '-01-01';
  const yearEnd = (year + 1) + '-01-01';
  const today = TODAY();
  const out = [];
  Store.state.properties.forEach(p => {
    if (p.statusCode !== 'K' && p.statusCode !== 'D') return;
    const tenants = getTenantsForProperty(p.id);
    const hasActive = tenants.some(t => t.status === 'active');
    const vacant = tenants.find(t => t.status === 'vacant');
    const prep = tenants.find(t => t.status === 'prep');
    if (!hasActive && (vacant || prep || p.statusCode === 'K')) {
      // Estimate vacant days = days since most recent paid ledger entry (or year start)
      const lastPaid = Store.state.rentLedger
        // A row with no month would crash the sort (a Sheet/SharePoint pull can
        // deliver one before the load-time migrations normalize it).
        .filter(r => r.propertyId === p.id && r.status === 'paid' && r.month)
        .sort((a,b) => String(b.month).localeCompare(String(a.month)))[0];
      const startVacant = lastPaid ? lastPaid.month + '-15' : yearStart;
      const effectiveStart = startVacant > yearStart ? startVacant : yearStart;
      const effectiveEnd = today < yearEnd ? today : yearEnd;
      const days = Math.max(0, daysBetween(effectiveStart, effectiveEnd));
      if (days === 0) return;
      // Estimated carrying cost: monthly insurance + tax + mortgage per vacant month
      const monthlyCost = ((p.insurance?.premium || 0) + (p.taxes?.annualAmount || 0)) / 12 + (p.loanDetail?.monthlyPayment || 0);
      // Estimated lost rent = average rent for K-Rental properties
      const avgRent = getActiveTenants().reduce((a,t) => a + t.rent, 0) / Math.max(getActiveTenants().length, 1);
      out.push({
        property: p,
        vacantSince: effectiveStart,
        days,
        carryingCost: Math.round(monthlyCost * days / 30),
        lostRent: Math.round(avgRent * days / 30),
        status: prep ? 'prepping' : vacant ? 'vacant' : 'no tenant',
      });
    }
  });
  return out;
}

Object.assign(window, { toCSV, downloadCSV, downloadBackup, restoreBackup, getVacancyReport });



// Two machines (and bank-import) can each mint a category with the same label, so the
// list accumulates duplicates — often an archived ghost with no kind at all. The ghost
// is invisible in the editor, so a wrong classification can't be fixed from the UI.
// Collapse by label: one surviving row per label, inheriting the explicit kind from
// whichever duplicate had one, and only archived when every duplicate was archived.
function collapseDuplicateCategories(state) {
  const list = state && state.lists && state.lists.categories;
  if (!Array.isArray(list) || !list.length) return false;
  const byLabel = new Map();
  const order = [];
  let changed = false;
  for (const c of list) {
    if (!c || typeof c.label !== 'string') { changed = true; continue; }
    const key = c.label.trim().toLowerCase();
    const has = k => k === 'income' || k === 'expense' || k === 'transfer';
    if (!byLabel.has(key)) { byLabel.set(key, { ...c }); order.push(key); continue; }
    const keep = byLabel.get(key);
    changed = true;
    if (!has(keep.kind) && has(c.kind)) keep.kind = c.kind;
    if (!c.archived) keep.archived = false;
    if (c.isDefault) keep.isDefault = true;
  }
  if (!changed) return false;
  state.lists.categories = order.map(k => byLabel.get(k));
  return true;
}


// Deletions the user actually asked for. Written at the delete call site (not inferred
// from a diff), kept in state so they survive a reload and reach the push, and pruned
// once they have been sent. `coll` matches the state key: 'properties', 'tenants', …
var _intentIdx = new WeakMap();   // _intentDeletes array -> Set of keys
function _intentKeys(list) {
  let set = _intentIdx.get(list);
  if (!set || set.size !== list.length) { set = new Set(list.map(d => d && (d.coll + ':' + d.id))); _intentIdx.set(list, set); }
  return set;
}
function markDeleted(s, coll, id) {
  if (!s || !coll || id == null) return;
  s._intentDeletes = Array.isArray(s._intentDeletes) ? s._intentDeletes : [];
  const key = coll + ':' + String(id);
  const keys = _intentKeys(s._intentDeletes);
  if (keys.has(key)) return;
  s._intentDeletes.push({ coll, id: String(id), at: new Date().toISOString() });
  keys.add(key);
  // Bounded: a record older than 90 days has long since been applied everywhere.
  if (s._intentDeletes.length > 500) {
    const cutoff = new Date(Date.now() - 90 * 24 * 3600 * 1000).toISOString();
    s._intentDeletes = s._intentDeletes.filter(d => String(d.at || '') > cutoff);
  }
}
function wasDeletedOnPurpose(coll, id) {
  const list = (Store.state && Store.state._intentDeletes) || [];
  return _intentKeys(list).has(coll + ':' + String(id));
}

// With intent recorded at every delete site, a deletion record minted AFTER intent
// recording began but carrying no matching intent entry cannot have come from a user
// action — it was inferred from a list that lost content. These are the small batches
// the burst purge is too coarse to catch, and they are authoritative on pull, so they
// would silently strip rows from a restore.
function dropUnintendedTombstones(state) {
  const since = state && state._intentSince;
  const list = state && state.tombstones;
  if (!since || !Array.isArray(list) || !list.length) return 0;
  const intent = new Set(((state._intentDeletes) || []).map(d => d && (d.coll + ':' + d.id)));
  const kept = list.filter(t => {
    if (!t || !t.at) return true;
    if (String(t.at) < String(since)) return true;         // predates intent recording
    return intent.has(t.coll + ':' + String(t.id));
  });
  if (kept.length === list.length) return 0;
  const n = list.length - kept.length;
  state.tombstones = kept;
  try { console.warn('[repair] discarded ' + n + ' deletion record(s) with no matching user action.'); } catch (e) {}
  return n;
}
// A wipe (or any wholesale list replacement) used to mint one tombstone per missing
// row, so a store can already hold hundreds of "deletions" nobody made. Those records
// ride to every machine and are replayed against every pull, which would eat a
// version-history restore row by row. Purge the bursts: a real person does not delete
// dozens of properties inside a few minutes. Explicit one-off deletes are untouched.
function purgeImplausibleTombstones(state) {
  const list = state && state.tombstones;
  if (!Array.isArray(list) || list.length < 12) return 0;
  const byColl = {};
  list.forEach(t => { if (t && t.coll) (byColl[t.coll] = byColl[t.coll] || []).push(t); });
  const doomed = new Set();
  Object.keys(byColl).forEach(coll => {
    const rows = byColl[coll].filter(t => t.at).sort((a, b) => String(a.at).localeCompare(String(b.at)));
    // Sliding 30-minute window; more than 12 deletions of one kind inside it is a burst.
    for (let i = 0; i < rows.length; i++) {
      const t0 = Date.parse(rows[i].at);
      if (isNaN(t0)) continue;
      let j = i;
      while (j + 1 < rows.length && Date.parse(rows[j + 1].at) - t0 <= 30 * 60 * 1000) j++;
      if (j - i + 1 > 12) { for (let k = i; k <= j; k++) doomed.add(rows[k]); i = j; }
    }
  });
  if (!doomed.size) return 0;
  // A wipe hits several lists at once: the property burst comes with a handful of
  // tenants, offers and contractors that are individually under the burst threshold
  // but were minted in the same minutes by the same accident. Widen the purge to the
  // whole time window the burst occupied, whatever collection the record names.
  const times = [...doomed].map(t => Date.parse(t.at)).filter(n => !isNaN(n));
  if (times.length) {
    const lo = Math.min(...times) - 60 * 1000, hi = Math.max(...times) + 60 * 1000;
    list.forEach(t => {
      if (!t || !t.at) return;
      const at = Date.parse(t.at);
      if (!isNaN(at) && at >= lo && at <= hi) doomed.add(t);
    });
  }
  state.tombstones = list.filter(t => !doomed.has(t));
  try { console.warn('[repair] discarded ' + doomed.size + ' deletion records that arrived in implausible bursts (a wipe, not real deletes).'); } catch (e) {}
  return doomed.size;
}
// ─── One rule for "does this category belong in profit & loss?" ───────────────
// A category's explicit kind (set in Settings → Categories) always wins. But two
// gaps sent ~$850k of balance-sheet money into the Income column: a category left
// on "Either" fell back to the amount's sign, and a category not in the list at
// all had no kind to read. Both now fall through to the NAME — financing draws,
// refi and sale proceeds, escrow deposits and account-to-account moves are never
// profit, whatever list they're in.
const TRANSFERISH = [
  /transfer/i, /\brefi\b|refinance/i, /rehab funds/i, /loan draw|\bdraw(s)?\b|funding/i,
  /\bemd\b|earnest/i, /\bdd (paid|received)\b|due diligence/i, /escrow/i,
  /proceeds/i, /^(rental )?sale$/i, /security deposit|deposit return/i, /bank deposit/i,
  /owner (draw|contribution)|capital contribution|distribution/i,
];
function categoryKindFor(label, listKind) {
  if (listKind === 'income' || listKind === 'expense' || listKind === 'transfer') return listKind;
  const s = String(label || '').trim();
  if (s && TRANSFERISH.some(re => re.test(s))) return 'transfer';
  return null;   // caller falls back to the amount's sign
}
// Label → kind map covering every category on a transaction, listed or not.
function categoryKindMap(state) {
  const s = state || (window.Store && Store.state) || {};
  const byLabel = {};
  // Duplicate labels are real: sync and bank-import both mint categories, so the list
  // can hold an archived ghost row with no kind alongside the row the user edited.
  // Resolve by precedence rather than last-write-wins, and treat 'archived' as a
  // TIE-BREAKER, not an exclusion — archiving means "stop offering this for new
  // records", not "forget how to classify it", so an archived row's explicit kind
  // still counts when it's the only row that has one.
  //   1. a row WITH an explicit kind beats a row without
  //   2. among rows with a kind, a live row beats an archived one
  const has = k => k === 'income' || k === 'expense' || k === 'transfer';
  const rank = c => (has(c.kind) ? 2 : 0) + (c.archived ? 0 : 1);
  const bestRank = {};
  ((s.lists && s.lists.categories) || []).forEach(c => {
    if (!c || typeof c.label !== 'string') return;
    const r = rank(c);
    if (!(c.label in byLabel) || r > bestRank[c.label]) { byLabel[c.label] = c.kind; bestRank[c.label] = r; }
  });
  const out = {};
  Object.keys(byLabel).forEach(k => { out[k] = categoryKindFor(k, byLabel[k]); });
  return { kindOf: label => (label in out ? out[label] : categoryKindFor(label, undefined)),
           listed: label => label in byLabel };
}
// ─── Late fees on rent ledger ───
const LATE_FEE_PCT = 0.05; // 5% of monthly rent
// ─── One rule for "is this charge Due, Late, or past notice?" ───────────────
// Four call sites each had their own version of this, and two of them ignored the
// day of the month entirely (`month < cur ? 'late' : 'upcoming'`) — so an unpaid
// charge for the CURRENT month kept reading "Due" well past the grace period, and
// the Late filter (how you find non-payers) stayed empty on the 12th. Grace ends
// after the 5th; a vacate notice is warranted after the 11th.
function rentStatusFor(month, today) {
  let d = String(today || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) { try { d = new Date().toISOString().slice(0, 10); } catch (e) { d = ''; } }
  const cur = d.slice(0, 7);
  if (!cur || !month) return 'upcoming';
  // A prior month is, by definition, past its own 11th — so it reads as past-notice,
  // not merely "late". Returning 'late' here contradicted the rule stated above and
  // made a months-old non-payer look no worse than someone six days late.
  if (month < cur) return 'vacate-due';
  if (month > cur) return 'upcoming';
  const day = parseInt(d.slice(-2), 10) || 0;
  if (day > 11) return 'vacate-due';
  if (day > 5) return 'late';
  return 'upcoming';
}

function lateFeeFor(ledger) {
  if (!ledger) return 0;
  if (ledger.lateFeeWaived) return 0;
  if (ledger.status !== 'late' && ledger.status !== 'vacate-due' && ledger.status !== 'partial') return 0;
  // No late fee if paid in full
  if (ledger.paid >= ledger.charge) return 0;
  // Section 8: the late fee is only about the TENANT's share. A housing-authority
  // payment that hasn't landed yet is not the tenant being late.
  const split = rentSplitFor(ledger);
  if (split && split.tenantPaid >= split.tenantPart - 0.005) return 0;
  // Per-tenant policy (set on the lease): flat or per-day fee, start day, cap.
  const t = (Store.state.tenants || []).find(x => x.id === ledger.tenantId);
  if (t && t.lateFeeAmount != null) {
    if (t.lateFeeAmount <= 0) return 0; // explicit "no late fee"
    const startDay = Math.min(Math.max(parseInt(t.lateFeeStartDay) || 2, 1), 28);
    const feeStart = ledger.month + '-' + String(startDay).padStart(2, '0');
    const today = TODAY();
    if (today < feeStart) return 0; // still in grace period
    let fee = t.lateFeeAmount;
    if (t.lateFeePerDay) fee = t.lateFeeAmount * (Math.max(0, daysBetween(feeStart, today)) + 1);
    if (t.lateFeeMax != null && t.lateFeeMax > 0) fee = Math.min(fee, t.lateFeeMax);
    return Math.round(fee);
  }
  return Math.round((split ? split.tenantPart : ledger.charge) * LATE_FEE_PCT);
}
function totalOwedFor(ledger) {
  return Math.max(0, ledger.charge - ledger.paid) + lateFeeFor(ledger);
}
function waiveLateFee(ledgerId, waive = true) {
  Store.update(s => {
    const r = s.rentLedger.find(x => x.id === ledgerId);
    if (r) r.lateFeeWaived = waive;
  });
}

Object.assign(window, {
  lateFeeFor, totalOwedFor, waiveLateFee, LATE_FEE_PCT,
});

// ─── Proration (move-in / move-out part way through a month) ───
// Days actually lived in the home that month, from the tenant's move-in / move-out dates.
function prorationFor(t, month) {
  if (!t || !/^\d{4}-\d{2}$/.test(month || '')) return null;
  const [y, m] = month.split('-').map(Number);
  const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const dayOf = d => (d && d.slice(0, 7) === month) ? parseInt(d.slice(8, 10), 10) || null : null;
  const inDay = dayOf(t.moveIn), outDay = dayOf(t.moveOut);
  if (!inDay && !outDay) return null;
  const first = inDay || 1, last = outDay || dim;
  const days = Math.max(0, last - first + 1);
  if (days >= dim) return null;
  return { factor: days / dim, days, dim, first, last, reason: inDay && outDay ? 'both' : inDay ? 'moveIn' : 'moveOut' };
}
// Charge fields for a brand-new ledger row: the full rent, or the prorated part of it.
function prorationCharge(t, month) {
  const pr = prorationFor(t, month);
  const rent = t.rent || 0;
  if (!pr) return { charge: rent };
  return { charge: Math.round(rent * pr.factor * 100) / 100, originalCharge: rent, prorateDays: pr.days, prorateDim: pr.dim };
}
function ledgerStatusFrom(r, today) {
  const paid = r.paid || 0, charge = r.charge || 0;
  if (paid > 0 && paid > charge + 0.005 && charge > 0) return 'overpaid';
  if (paid >= charge - 0.005 && (paid > 0 || charge === 0)) return 'paid';
  if (paid > 0) return 'partial';
  return rentStatusFor(r.month, today);
}
// Prorate an existing month's charge from the tenant's move-in / move-out date.
function prorateLedger(ledgerId) {
  Store.update(s => {
    const r = s.rentLedger.find(x => x.id === ledgerId);
    const t = r && s.tenants.find(x => x.id === r.tenantId);
    const pr = t && prorationFor(t, r.month);
    if (!pr) return;
    if (r.originalCharge == null) r.originalCharge = r.charge;
    r.charge = Math.round(r.originalCharge * pr.factor * 100) / 100;
    r.prorateDays = pr.days; r.prorateDim = pr.dim;
    r.reducedCharge = false;
    r.splitTenant = null; r.splitPha = null;
    r.status = ledgerStatusFrom(r, s.today);
  });
}
// Put a month back to the full charge (undo a proration or a hand-adjusted amount).
function resetLedgerCharge(ledgerId) {
  Store.update(s => {
    const r = s.rentLedger.find(x => x.id === ledgerId);
    if (!r) return;
    if (r.originalCharge != null) r.charge = r.originalCharge;
    r.originalCharge = null; r.prorateDays = null; r.prorateDim = null; r.reducedCharge = false;
    r.splitTenant = null; r.splitPha = null;
    r.status = ledgerStatusFrom(r, s.today);
  });
}
// Set a month's amounts by hand (e.g. the housing authority prorated differently).
// tenantPart / phaPart are only for Section 8 leases; leave null to use the lease split.
function setLedgerAmounts(ledgerId, { charge, tenantPart = null, phaPart = null }) {
  Store.update(s => {
    const r = s.rentLedger.find(x => x.id === ledgerId);
    if (!r || !(charge >= 0)) return;
    if (r.originalCharge == null && Math.abs(charge - (r.charge || 0)) > 0.005) r.originalCharge = r.charge;
    // A hand-set amount replaces the day-count proration (Reset brings back the full rent).
    if (Math.abs(charge - (r.charge || 0)) > 0.005) { r.prorateDays = null; r.prorateDim = null; }
    r.charge = Math.round(charge * 100) / 100;
    r.splitTenant = tenantPart != null ? Math.round(tenantPart * 100) / 100 : null;
    r.splitPha = phaPart != null ? Math.round(phaPart * 100) / 100 : null;
    r.status = ledgerStatusFrom(r, s.today);
  });
}

// ─── Section 8: tenant share vs housing-authority share ───
const PHA_PAYER_RE = /inlivian|housing auth|housing\s*authority|charlotte housing|\bhcv\b|\bhap\b|section\s*8|voucher|\bpha\b|treasurer/i;
function isSection8Tenant(t) { return !!t && (t.source === 'Section 8' || t.phaPortion != null) && (Number(t.phaPortion) || 0) > 0; }
// Who a linked payment came from: a saved choice, else a guess from the bank description.
const ledgerIdList = v => String(v || '').split(',').map(x => x.trim()).filter(Boolean);
const ledgerAmt = v => (v == null || v === '' || isNaN(Number(v))) ? null : Number(v);
function rentPayerFor(r, tx) {
  if (r && ledgerIdList(r.payerPha).includes(String(tx.id))) return 'pha';
  if (r && ledgerIdList(r.payerTenant).includes(String(tx.id))) return 'tenant';
  return PHA_PAYER_RE.test((tx.desc || '') + ' ' + (tx.payee || '')) ? 'pha' : 'tenant';
}
// For a Section 8 month: each side's share of the charge and what each has paid.
// Shares follow the lease split, scaled to this month's charge (so a prorated month
// prorates both), unless the month was set by hand.
function rentSplitFor(r) {
  if (!r) return null;
  const s = Store.state;
  const t = (s.tenants || []).find(x => x.id === r.tenantId);
  if (!isSection8Tenant(t)) return null;
  const pha = Number(t.phaPortion) || 0, ten = Number(t.tenantPortion) || 0;
  const full = (pha + ten) || t.rent || 0;
  const ratio = full ? (r.charge || 0) / full : 0;
  const st = ledgerAmt(r.splitTenant), sp = ledgerAmt(r.splitPha);
  const tenantPart = st != null ? st : Math.round(ten * ratio * 100) / 100;
  const phaPart = sp != null ? sp : Math.round(((r.charge || 0) - tenantPart) * 100) / 100;
  const p = (s.properties || []).find(x => x.id === r.propertyId);
  const addrLower = ((p && p.address) || '').toLowerCase().trim();
  const addrShort = addrLower.split(',')[0].replace(/\s*#\w+\s*$/, '').trim();
  const tagged = pj => { const pl = (pj || '').toLowerCase().trim(); return !!pl && !!addrLower && (pl === addrLower || pl.includes(addrShort) || addrLower.includes(pl)); };
  const ids = (r.linkedTxIds && r.linkedTxIds.length) ? r.linkedTxIds : (r.linkedTxId ? [r.linkedTxId] : []);
  let tenantPaid = 0, phaPaid = 0;
  ids.forEach(id => {
    const tx = (s.transactions || []).find(x => x.id === id);
    if (!tx) return;
    const amt = txRentAmtForMonth(tx, tagged, r.month);
    if (!amt) return;
    if (rentPayerFor(r, tx) === 'pha') phaPaid += amt; else tenantPaid += amt;
  });
  // Anything recorded by hand beyond the linked deposits counts as the tenant's.
  tenantPaid += Math.max(0, (r.paid || 0) - tenantPaid - phaPaid);
  return { tenantPart, phaPart, tenantPaid, phaPaid };
}
function setRentPayer(ledgerId, txId, payer) {
  Store.update(s => {
    const r = s.rentLedger.find(x => x.id === ledgerId);
    if (!r) return;
    // Kept as two comma-separated id lists so it syncs as plain text columns.
    const id = String(txId);
    const pha = ledgerIdList(r.payerPha).filter(x => x !== id), ten = ledgerIdList(r.payerTenant).filter(x => x !== id);
    (payer === 'pha' ? pha : ten).push(id);
    r.payerPha = pha.join(','); r.payerTenant = ten.join(',');
  });
}

Object.assign(window, {
  prorationFor, prorationCharge, prorateLedger, resetLedgerCharge, setLedgerAmounts, ledgerStatusFrom,
  isSection8Tenant, rentPayerFor, rentSplitFor, setRentPayer,
});

// ─── Tenant rent history ───
function getRentForMonth(tenant, monthIso) {
  const dayOne = monthIso + '-01';
  const history = (tenant.rentHistory || []).slice().sort((a,b) => a.effectiveDate.localeCompare(b.effectiveDate));
  let amount = tenant.rent || 0;
  for (const h of history) {
    if (h.effectiveDate <= dayOne) amount = h.amount;
    else break;
  }
  return amount;
}
function addRentChange(tenantId, change) {
  Store.update(s => {
    const t = s.tenants.find(x => x.id === tenantId);
    if (!t) return;
    t.rentHistory = t.rentHistory || [];
    t.rentHistory.push({ effectiveDate: change.effectiveDate, amount: change.amount, note: change.note || '' });
    t.rentHistory.sort((a,b) => a.effectiveDate.localeCompare(b.effectiveDate));
    const today = s.today;
    const mostRecentPast = t.rentHistory.filter(h => h.effectiveDate <= today).pop();
    if (mostRecentPast) t.rent = mostRecentPast.amount;
    // Update unpaid future ledger entries
    s.rentLedger.forEach(r => {
      if (r.tenantId !== tenantId) return;
      if (r.status === 'paid' || r.status === 'partial') return;
      const newAmt = getRentForMonth(t, r.month);
      if (newAmt !== r.charge) r.charge = newAmt;
    });
  });
}
function deleteRentChange(tenantId, idx) {
  Store.update(s => {
    const t = s.tenants.find(x => x.id === tenantId);
    if (!t || !t.rentHistory) return;
    t.rentHistory.splice(idx, 1);
  });
}

// ─── Lease renewal candidates ───
function getLeaseRenewalCandidates() {
  const today = TODAY();
  const out = [];
  Store.state.tenants.forEach(t => {
    if (t.status !== 'active' || !t.leaseEnd) return;
    const days = daysBetween(today, t.leaseEnd);
    if (days < -7 || days > 90) return;
    out.push({ tenant: t, days });
  });
  return out.sort((a,b) => a.days - b.days);
}

Object.assign(window, {
  getRentForMonth, addRentChange, deleteRentChange,
  getLeaseRenewalCandidates,
});

// ─── Managed lists (categories, payment sources, loan types) ───
function getList(listKey, { includeArchived = false } = {}) {
  const list = (Store.state.lists?.[listKey]) || [];
  const filtered = includeArchived ? list : list.filter(x => !x.archived);
  // Always alphabetical by label (case-insensitive), so every dropdown reads A→Z.
  // Coerce to String — some list items can carry a numeric label.
  return [...filtered].sort((a, b) =>
    String(a.label ?? '').localeCompare(String(b.label ?? ''), undefined, { sensitivity: 'base', numeric: true }));
}
// Properties sorted alphabetically by address — use for dropdown option lists.
function sortedProperties() {
  return [...(Store.state.properties || [])].sort((a, b) =>
    String(a.address ?? '').localeCompare(String(b.address ?? ''), undefined, { sensitivity: 'base', numeric: true }));
}
let _listSeq = 0;
function addListItem(listKey, item) {
  Store.update(s => {
    s.lists = s.lists || {};
    s.lists[listKey] = s.lists[listKey] || [];
    const label = String((item && item.label) || '').trim();
    const key = label.toLowerCase();
    const existing = key ? s.lists[listKey].find(x => x && String(x.label || '').trim().toLowerCase() === key) : null;
    if (existing) {
      // Re-adding a label that's already there (often an archived one the user forgot
      // about) used to push a duplicate. Bring the original back and take the new kind.
      existing.archived = false;
      if (item && item.kind !== undefined && item.kind !== null && item.kind !== '') existing.kind = item.kind;
      return;
    }
    const id = listKey + '-' + Date.now().toString(36) + (_listSeq++) + deviceTag();
    s.lists[listKey].push({ id, archived: false, isDefault: false, ...item, label: label || item.label });
  });
}
// Move every record tagged with one label onto another. Shared by rename and by
// delete-with-retag, which must NOT rename the row it's about to remove.
function retagListLabel(s, listKey, oldLabel, newLabel) {
  if (!oldLabel || oldLabel === newLabel) return;
  if (listKey === 'categories') {
    (s.transactions || []).forEach(t => {
      if (t.category === oldLabel) t.category = newLabel;
      if (t.splits) t.splits.forEach(sp => { if (sp.category === oldLabel) sp.category = newLabel; });
    });
  } else if (listKey === 'paymentSources') {
    (s.tenants || []).forEach(tn => { if (tn.source === oldLabel) tn.source = newLabel; });
    (s.rentLedger || []).forEach(r => { if (r.source === oldLabel) r.source = newLabel; });
  } else if (listKey === 'loanTypes') {
    (s.properties || []).forEach(p => { if (p.loanType === oldLabel) p.loanType = newLabel; });
  } else if (listKey === 'vestingLLCs') {
    (s.properties || []).forEach(p => { if (p.vestingLLC === oldLabel) p.vestingLLC = newLabel; });
  } else if (listKey === 'propertyTypes') {
    (s.properties || []).forEach(p => { if (p.type === oldLabel) p.type = newLabel; });
  }
}
function renameListItem(listKey, id, newLabel) {
  Store.update(s => {
    const item = (s.lists && s.lists[listKey] || []).find(x => x.id === id);
    if (!item) return;
    const oldLabel = item.label;
    item.label = newLabel;
    retagListLabel(s, listKey, oldLabel, newLabel);
    if (listKey === 'categories') collapseDuplicateCategories(s);
  });
}
// Category kind drives the whole P&L: 'income'/'expense' classify a line, 'transfer'
// keeps it out of profit entirely (moving money between your own accounts, loan draws,
// refi proceeds, tenant deposits), and unset falls back to the sign of the amount.
// It had no editor anywhere, so 29 of 46 categories sat unset and every positive
// transfer counted as income.
function setListItemKind(listKey, id, kind) {
  Store.update(s => {
    const item = (s.lists && s.lists[listKey] || []).find(x => x.id === id);
    if (!item) return;
    if (kind) item.kind = kind; else delete item.kind;
  });
}
function archiveListItem(listKey, id) {
  Store.update(s => {
    const item = s.lists[listKey].find(x => x.id === id);
    if (item) item.archived = !item.archived;
  });
}
// Delete a list item, optionally reassigning every record tagged with it to
// another label first (reuses the rename propagation, then removes the item).
function deleteListItem(listKey, id, reassignLabel) {
  Store.update(s => {
    const list = (s.lists && s.lists[listKey]) || [];
    const item = list.find(x => x.id === id);
    if (!item) return;
    const oldLabel = item.label;
    markDeleted(s, 'lists.' + listKey, id);
    s.lists[listKey] = list.filter(x => x.id !== id);
    if (reassignLabel) retagListLabel(s, listKey, oldLabel, reassignLabel);
  });
}
function updateListItemKind(listKey, id, kind) {
  Store.update(s => {
    const item = s.lists[listKey].find(x => x.id === id);
    if (item) item.kind = kind;
  });
}
function countUsage(listKey, label) {
  const s = Store.state;
  if (listKey === 'categories') {
    let n = 0;
    s.transactions.forEach(t => {
      if (t.category === label) n++;
      if (t.splits) t.splits.forEach(sp => { if (sp.category === label) n++; });
    });
    return n;
  }
  if (listKey === 'paymentSources') {
    return s.tenants.filter(t => t.source === label).length
      + s.rentLedger.filter(r => r.source === label).length;
  }
  if (listKey === 'loanTypes') {
    return s.properties.filter(p => p.loanType === label).length;
  }
  if (listKey === 'vestingLLCs') {
    return s.properties.filter(p => p.vestingLLC === label).length;
  }
  if (listKey === 'propertyTypes') {
    return s.properties.filter(p => p.type === label).length;
  }
  return 0;
}

Object.assign(window, {
  getList, addListItem, renameListItem, archiveListItem, deleteListItem, updateListItemKind, countUsage,
});

// ─── Bank accounts (referenced by transactions via acct = account id) ───
const ACCOUNT_KINDS = ['checking', 'savings', 'credit', 'cash'];
let _acctSeq = 0;
function addAccount(label, kind) {
  // Device-tagged: two machines adding an account in the same millisecond would
  // otherwise mint one id, and the id IS the sync key.
  const id = 'acct-' + Date.now().toString(36) + (_acctSeq++) + deviceTag();
  Store.update(s => {
    s.accounts = s.accounts || [];
    s.accounts.push({ id, label: (label || '').trim(), kind: kind || 'checking' });
  });
  return id;
}
function updateAccount(id, patch) {
  Store.update(s => {
    const a = (s.accounts || []).find(x => x.id === id);
    if (a) Object.assign(a, patch);
  });
}
function deleteAccount(id) {
  Store.update(s => { markDeleted(s, 'accounts', id); s.accounts = (s.accounts || []).filter(x => x.id !== id); });
}
function accountUsage(id) {
  return (Store.state.transactions || []).filter(t => String(t.acct) === String(id)).length;
}

// ─── Team members (referenced by properties via assigned = name string) ───
function addTeamMember(name) {
  const n = (name || '').trim();
  Store.update(s => {
    s.team = s.team || [];
    if (n && !s.team.includes(n)) s.team.push(n);
  });
}
function renameTeamMember(oldName, newName) {
  const n = (newName || '').trim();
  if (!n) return;
  Store.update(s => {
    const i = (s.team || []).indexOf(oldName);
    if (i >= 0) s.team[i] = n;
    // Propagate the rename to every property assigned to this person
    (s.properties || []).forEach(p => { if (p.assigned === oldName) p.assigned = n; });
  });
}
function removeTeamMember(name) {
  Store.update(s => { s.team = (s.team || []).filter(x => x !== name); });
}
function teamUsage(name) {
  return (Store.state.properties || []).filter(p => p.assigned === name).length;
}

Object.assign(window, {
  ACCOUNT_KINDS, addAccount, updateAccount, deleteAccount, accountUsage,
  addTeamMember, renameTeamMember, removeTeamMember, teamUsage,
});

// ─── Calendar event completion (events are derived; we persist a set of done keys) ───
function toggleEventDone(key) {
  if (!key) return;
  Store.update(s => {
    s.completedEvents = s.completedEvents || {};
    if (s.completedEvents[key]) delete s.completedEvents[key];
    else s.completedEvents[key] = true;
  });
}
function isEventDone(key) {
  return !!(Store.state.completedEvents && Store.state.completedEvents[key]);
}
Object.assign(window, { toggleEventDone, isEventDone });

// ─── Tasks: priority + checklist ───
const TASK_PRIORITY = ['high', 'normal', 'low'];
const TASK_PRIORITY_LABEL = { high: 'High', normal: 'Normal', low: 'Low' };
const TASK_PRIORITY_TONE  = { high: 'brick', normal: 'ghost', low: 'ghost' };

function toggleTaskChecklistItem(taskId, itemId) {
  Store.update(s => {
    const r = (s.reminders || []).find(x => x.id === taskId);
    if (!r || !Array.isArray(r.checklist)) return;
    const it = r.checklist.find(c => c.id === itemId);
    if (it) it.done = !it.done;
  });
}

function addDaysISO(iso, n) {
  if (!iso) return null;
  const d = new Date(iso + 'T12:00:00');
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}

// ─── Unified calendar event aggregation ──────────────────────────────────────
// One place that turns every dated thing in the app into a normalized event:
//   { key, cat, date, title, sub, propertyId?, taskId?, priority?, recurrence?, done, days }
// `cat` drives the legend, filters, and color. Derived (non-task) events use the
// existing completedEvents set for done-state; tasks use the reminders model.
const CAL_CATS = {
  task:      { label: 'Tasks',         color: 'var(--ochre)'     },
  rent:      { label: 'Rent due',      color: 'var(--sage)'      },
  lease:     { label: 'Lease ends',    color: 'var(--blue)'      },
  insurance: { label: 'Insurance',     color: 'var(--tan)'       },
  tax:       { label: 'Property tax',  color: '#7a5c1e'          },
  refi:      { label: 'Refi',          color: 'var(--blue-deep)' },
  exch:      { label: '1031',          color: 'var(--brick)'     },
  deal:      { label: 'Sale / closing',color: 'var(--blue-deep)' },
  maint:     { label: 'Maintenance',   color: '#4f6d70'         },
  timeoff:   { label: 'Time off',      color: '#6b5b95'          },
};
const CAL_CAT_ORDER = ['task', 'maint', 'rent', 'lease', 'insurance', 'tax', 'refi', 'exch', 'deal', 'timeoff'];

function buildCalendarEvents(fromIso, toIso) {
  const s = Store.state;
  const today = TODAY();
  const out = [];
  const inRange = d => d && d >= fromIso && d <= toIso;
  const push = e => { if (inRange(e.date)) out.push(e); };

  // Time off — one chip per day of each approved absence
  (s.timeOff || []).forEach(t => {
    if (!t.startDate) return;
    const emp = (s.employees || []).find(e => e.id === t.employeeId);
    // An absence whose employee record is gone (removed, or not yet pulled on this
    // device) used to vanish from the calendar entirely. Show it — an unexplained
    // gap in the schedule is worse than a row labelled "Unassigned".
    const who = emp ? emp.name : 'Unassigned';
    // An inverted range (end before start) ended the loop immediately and produced
    // no chips at all: saved, no error, invisible. Read it in the order that works.
    const a = t.endDate && t.endDate < t.startDate ? t.endDate : t.startDate;
    const b = t.endDate && t.endDate < t.startDate ? t.startDate : (t.endDate || t.startDate);
    for (let d = a, guard = 0; d <= b && guard < 400; d = addDaysISO(d, 1), guard++) {
      push({ key: 'timeoff:' + t.id + ':' + d, cat: 'timeoff', date: d, timeOffId: t.id,
        title: who + ' — ' + (TIME_OFF_LABEL[t.type] || 'Time off') + (t.halfDay ? ' (half day)' : ''),
        sub: t.note || '', done: isEventDone('timeoff:' + t.id + ':' + d) || d < today });
    }
  });

  // Tasks (reminders). Completed one-offs stay on their due date as a done chip:
  // dropping them made a task the user had just ticked disappear from the month
  // entirely, which read as "it didn't save" and left no way to undo the tick.
  (s.reminders || []).forEach(r => {
    if (!r.dueDate) return;
    const prop = getProperty(r.propertyId);
    push({
      key: 'task:' + r.id, cat: 'task', date: r.dueDate, taskId: r.id,
      title: r.title, sub: prop ? prop.address : 'General', propertyId: r.propertyId,
      priority: r.priority || 'normal', recurrence: r.recurrence || 'none', done: !!r.done,
    });
  });

  // Logged maintenance — the work log is dated, so it belongs on the calendar.
  // Unlike derived milestones these carry their own status, so done-state reads
  // from the record itself (not completedEvents) and checking one off writes back.
  (s.maintenance || []).forEach(m => {
    if (!m.date) return;
    const prop = getProperty(m.propertyId);
    const bits = [];
    if (m.vendor) bits.push(m.vendor);
    if (m.cost) bits.push(fmtMoney(m.cost));
    if (prop) bits.unshift(prop.address);
    push({
      key: 'maint:' + m.id, cat: 'maint', date: m.date, maintId: m.id,
      title: (m.description || m.category || 'Maintenance'),
      sub: bits.join(' · '), propertyId: m.propertyId,
      done: m.status === 'done',
    });
  });

  // Per-property dated milestones
  (s.properties || []).forEach(p => {
    if (p.insurance && p.insurance.renewalDate) {
      const k = 'ins:' + p.id + ':' + p.insurance.renewalDate;
      push({ key: k, cat: 'insurance', date: p.insurance.renewalDate,
        title: 'Insurance renewal' + (p.insurance.carrier ? ' · ' + p.insurance.carrier : ''),
        sub: p.address, propertyId: p.id, done: isEventDone(k) });
    }
    if (p.taxes && p.taxes.dueDate && !p.taxes.escrowed && !(p.loanDetail || {}).escrowedTaxes) {
      const k = 'tax:' + p.id + ':' + p.taxes.dueDate;
      push({ key: k, cat: 'tax', date: p.taxes.dueDate,
        title: 'Property tax due' + (p.taxes.annualAmount ? ' · ' + fmtMoney(p.taxes.annualAmount) : ''),
        sub: p.address, propertyId: p.id, done: isEventDone(k) });
    }
    if (p.signingDate) {
      const k = 'sign:' + p.id + ':' + p.signingDate;
      push({ key: k, cat: 'deal', date: p.signingDate, title: 'Signing' + (fmtClock(p.closingTime) ? ' · ' + fmtClock(p.closingTime) : ''),
        sub: p.address, propertyId: p.id, done: isEventDone(k) });
    }
    if (p.saleSigningDate) {
      const k = 'salesign:' + p.id + ':' + p.saleSigningDate;
      push({ key: k, cat: 'deal', date: p.saleSigningDate, title: 'Sale signing' + (fmtClock(p.saleSigningTime) ? ' · ' + fmtClock(p.saleSigningTime) : ''),
        sub: p.address, propertyId: p.id, done: isEventDone(k) });
    }
    if (p.ddDate) {
      const k = 'dd:' + p.id + ':' + p.ddDate;
      push({ key: k, cat: 'deal', date: p.ddDate, title: 'Due-diligence deadline',
        sub: p.address, propertyId: p.id, done: isEventDone(k) });
    }
  });

  // Lease ends
  (s.tenants || []).forEach(t => {
    if (t.status !== 'active' || !t.leaseEnd) return;
    const prop = getProperty(t.propertyId);
    const k = 'lease:' + t.id + ':' + t.leaseEnd;
    push({ key: k, cat: 'lease', date: t.leaseEnd, title: 'Lease ends · ' + (t.name || 'Tenant'),
      sub: prop ? prop.address : '', propertyId: t.propertyId, done: isEventDone(k) });
  });

  // Refi target closes
  (s.refis || []).forEach(r => {
    if (r.status === 'done' || !r.targetClose) return;
    const prop = getProperty(r.propertyId);
    const k = 'refi:' + r.id + ':' + r.targetClose;
    push({ key: k, cat: 'refi', date: r.targetClose,
      title: 'Refi target close' + (r.lender ? ' · ' + r.lender : ''),
      sub: prop ? prop.address : '', propertyId: r.propertyId, done: isEventDone(k) });
  });

  // 1031 exchange deadlines (45-day ID + 180-day close). The date is part of the
  // key: keyed on the exchange alone, editing the relinquished sale date carried the
  // old "done" tick onto the new deadline, so a live deadline showed up pre-completed.
  (s.exchanges || []).forEach(e => {
    if (e.status !== 'active' || !e.relinquishedSoldDate) return;
    const d45 = addDaysISO(e.relinquishedSoldDate, 45), d180 = addDaysISO(e.relinquishedSoldDate, 180);
    const k45 = 'x45:' + e.id + ':' + d45, k180 = 'x180:' + e.id + ':' + d180;
    push({ key: k45, cat: 'exch', date: d45,
      title: '45-day 1031 ID deadline', sub: e.relinquishedAddress || '', done: isEventDone(k45) });
    push({ key: k180, cat: 'exch', date: d180,
      title: '180-day 1031 close', sub: e.relinquishedAddress || '', done: isEventDone(k180) });
  });

  // Rent due — 1st of each month in range (portfolio-wide), if there are renters
  const renters = (s.tenants || []).filter(t => t.status === 'active' && (t.rent || 0) > 0);
  if (renters.length) {
    let m = fromIso.slice(0, 7);
    const endM = toIso.slice(0, 7);
    let guard = 0;
    while (m <= endM && guard < 240) {
      const d = m + '-01';
      const k = 'rent:' + m;
      push({ key: k, cat: 'rent', date: d,
        title: 'Rent due · ' + renters.length + ' tenant' + (renters.length === 1 ? '' : 's'),
        sub: '', done: isEventDone(k) });
      m = addMonthsISO(d, 1).slice(0, 7);
      guard++;
    }
  }

  out.forEach(e => { e.days = daysBetween(today, e.date); });
  out.sort((a, b) => a.date.localeCompare(b.date) || CAL_CAT_ORDER.indexOf(a.cat) - CAL_CAT_ORDER.indexOf(b.cat));
  // Last line of defence against visible duplicates. Keys are unique per source
  // record, so a repeat means two records share an id (mid-sync, or data that
  // predates the id repair). dedupeIds fixes the cause on load; collapsing here
  // means the user never sees the same chip twice in the meantime, and React never
  // gets two children with one key.
  const seenKeys = new Set();
  return out.filter(e => { if (seenKeys.has(e.key)) return false; seenKeys.add(e.key); return true; });
}

// Upcoming events for the dashboard peek: a window around today, open items only.
function getUpcomingCalendarEvents(withinDays = 21, daysPast = 14) {
  const today = TODAY();
  return buildCalendarEvents(addDaysISO(today, -daysPast), addDaysISO(today, withinDays))
    .filter(e => !e.done)
    .sort((a, b) => a.date.localeCompare(b.date));
}

// Complete an event regardless of kind (task vs. derived milestone). Every kind
// toggles: a task ticked by mistake can be un-ticked, which the task branch used to
// make impossible (completeReminder only ever moved forward).
function completeCalendarEvent(e) {
  if (!e) return;
  if (e.taskId) {
    if (e.done) updateReminder(e.taskId, { done: false });
    else completeReminder(e.taskId);
  }
  else if (e.maintId) updateMaintenance(e.maintId, { status: e.done ? 'open' : 'done' });
  else toggleEventDone(e.key);
}

Object.assign(window, {
  TASK_PRIORITY, TASK_PRIORITY_LABEL, TASK_PRIORITY_TONE, toggleTaskChecklistItem,
  addDaysISO, CAL_CATS, CAL_CAT_ORDER,
  buildCalendarEvents, getUpcomingCalendarEvents, completeCalendarEvent,
});

// ─── Transaction triage mutation ───
function commitImportRows(rows) {
  Store.update(s => {
    // Device-tagged ids via the shared helper. A local-max counter mints the same
    // 't501' on two machines importing at the same time, and since the id IS the
    // sync key (RecID), one row then PATCHes over the other — a real transaction
    // destroyed, invisibly. Called per row inside the loop on purpose: the helper
    // re-scans the array, and each pushed row is already in it.
    rows.forEach(r => {
      s.transactions.push({
        id: nextId(s.transactions, 't', 1),
        date: r.date, acct: r.acct, desc: r.desc, amount: r.amount,
        payee: r.payee || '', category: r.category || '', project: r.project || '',
        monthSheet: '', importBatch: r.batch || s.today,
      });
    });
  });
}

// ────────── Display helpers ──────────

// ─── Pipeline statuses (data-driven; editable in Settings) ───────────────────
// Behaviour keys off the SYSTEM codes below (A utilities prompt, C/F/G staleness,
// G contract, I/J archive, K rental). Labels/colors/order are user-editable, and
// custom statuses can be added. `lane` places a status: pipeline (linear A→H),
// rental (K sidecar), or archive (I/J). STATUS_LABEL / STATUS_ORDER are kept live.
const SYSTEM_STATUS_INFO = {
  A: 'shows the "set up utilities" prompt when a property leaves it',
  C: 'drives the stale-deal warning (over 60 days)',
  F: 'drives the stale-deal warning (over 45 days)',
  G: 'is the Under Contract step and triggers the contract confirmation',
  H: 'is the Pending 1031 step',
  I: 'is the Sold archive state (powers P&L, tax binder, sold-gap checks)',
  J: 'is the Failed archive state',
  K: 'is the Rental sidecar (powers tenants, refi, rental vesting)',
};
function defaultStatuses() {
  return [
    { code:'A', label:'Coming Soon',       lane:'pipeline', system:true, tone:null },
    { code:'B', label:'Rehab Not Started', lane:'pipeline', system:true, tone:null },
    { code:'C', label:'Rehab',             lane:'pipeline', system:true, tone:null },
    { code:'D', label:'Ready to Rent',     lane:'pipeline', system:true, tone:null },
    { code:'E', label:'Ready to List',     lane:'pipeline', system:true, tone:null },
    { code:'F', label:'On Market',         lane:'pipeline', system:true, tone:null },
    { code:'G', label:'Under Contract',    lane:'pipeline', system:true, tone:null },
    { code:'H', label:'Pending 1031',      lane:'pipeline', system:true, tone:null },
    { code:'K', label:'Rental',            lane:'rental',   system:true, tone:null },
    { code:'I', label:'Sold',              lane:'archive',  system:true, tone:null },
    { code:'J', label:'Failed',            lane:'archive',  system:true, tone:null },
  ];
}

// Curated brand tones used for custom statuses and recoloring. Each maps to the
// same soft-bg / strong-fg / border recipe the default pips use.
const STATUS_TONES = {
  sand:  { bg:'#f0e8d8',            fg:'#6a5b30',           border:'#d8c98e' },
  ochre: { bg:'var(--ochre-soft)',  fg:'var(--ochre)',      border:'#d9b780' },
  sky:   { bg:'var(--blue-tint)',   fg:'var(--blue-deep)',  border:'var(--blue-soft)' },
  tan:   { bg:'var(--tan-soft)',    fg:'var(--tan)',        border:'#c8bd9e' },
  sage:  { bg:'var(--sage-soft)',   fg:'var(--sage)',       border:'#b9cba8' },
  blue:  { bg:'var(--blue-soft)',   fg:'var(--blue-deep)',  border:'var(--blue)' },
  brick: { bg:'var(--brick-soft)',  fg:'var(--brick)',      border:'#d8a89e' },
  slate: { bg:'var(--paper-3)',     fg:'var(--ink-2)',      border:'var(--rule)' },
};
const STATUS_TONE_KEYS = Object.keys(STATUS_TONES);

// Live, mutated-in-place so existing references across files stay valid.
const STATUS_LABEL = {};
const STATUS_ORDER = [];
const STATUS_TONE = {};   // code -> tone key (null = use the .pip--CODE class)
function getStatuses() {
  return (Store.state && Array.isArray(Store.state.statuses) && Store.state.statuses.length)
    ? Store.state.statuses : defaultStatuses();
}
function getStatus(code) { return getStatuses().find(s => s.code === code) || null; }
function rebuildStatusGlobals() {
  const list = getStatuses();
  Object.keys(STATUS_LABEL).forEach(k => delete STATUS_LABEL[k]);
  Object.keys(STATUS_TONE).forEach(k => delete STATUS_TONE[k]);
  STATUS_ORDER.length = 0;
  list.forEach(s => {
    STATUS_LABEL[s.code] = s.label;
    STATUS_TONE[s.code] = s.tone || null;
    if (s.lane === 'pipeline') STATUS_ORDER.push(s.code);
  });
}

// ── Status editor mutations ──
function nextStatusCode() {
  const used = new Set(getStatuses().map(s => s.code));
  for (let i = 0; i < 26; i++) { const c = String.fromCharCode(65 + i); if (!used.has(c)) return c; }
  let n = 1; while (used.has('S' + n)) n++; return 'S' + n; // overflow fallback
}
function nextStatusTone() {
  const used = getStatuses().map(s => s.tone).filter(Boolean);
  return STATUS_TONE_KEYS.find(t => !used.includes(t)) || STATUS_TONE_KEYS[used.length % STATUS_TONE_KEYS.length];
}
function addStatus({ label, lane = 'pipeline' } = {}) {
  const code = nextStatusCode();
  Store.update(s => {
    s.statuses = getStatuses().map(x => ({ ...x }));
    const item = { code, label: (label || 'New status').trim(), lane, system:false, tone: nextStatusTone() };
    if (lane === 'pipeline') {
      // insert after the last pipeline lane status
      let idx = -1;
      s.statuses.forEach((x, i) => { if (x.lane === 'pipeline') idx = i; });
      s.statuses.splice(idx + 1, 0, item);
    } else {
      s.statuses.push(item);
    }
    rebuildStatusGlobals();
  });
  return code;
}
function updateStatus(code, patch) {
  Store.update(s => {
    s.statuses = getStatuses().map(x => x.code === code ? { ...x, ...patch } : { ...x });
    rebuildStatusGlobals();
  });
}
function reorderStatus(code, dir) {  // dir: -1 up, +1 down — within the same lane
  Store.update(s => {
    const list = getStatuses().map(x => ({ ...x }));
    const i = list.findIndex(x => x.code === code);
    if (i < 0) return;
    const lane = list[i].lane;
    // find the adjacent index in the same lane in the requested direction
    let j = i + dir;
    while (j >= 0 && j < list.length && list[j].lane !== lane) j += dir;
    if (j < 0 || j >= list.length) return;
    const [moved] = list.splice(i, 1);
    list.splice(j, 0, moved);
    s.statuses = list;
    rebuildStatusGlobals();
  });
}
function deleteStatus(code, reassignTo) {
  Store.update(s => {
    s.statuses = getStatuses().filter(x => x.code !== code).map(x => ({ ...x }));
    if (reassignTo) {
      s.properties.forEach(p => {
        if (p.statusCode === code) {
          p.statusCode = reassignTo;
          p.stageHistory = p.stageHistory || [];
          p.stageHistory.push({ from: code, to: reassignTo, at: s.today, note: 'Status "'+code+'" deleted — reassigned', by: 'settings' });
        }
        // rewrite any history references so labels resolve
        (p.stageHistory || []).forEach(h => { if (h.to === code) h.to = reassignTo; if (h.from === code) h.from = reassignTo; });
      });
    }
    rebuildStatusGlobals();
  });
}
function statusUsage(code) {
  return (Store.state.properties || []).filter(p => p.statusCode === code).length;
}

function fmtMoney(n, opts={}) {
  if (n == null || isNaN(n)) return '—';
  const abs = Math.abs(n);
  const sign = n < 0 ? '−' : '';
  const s = abs.toLocaleString(undefined, { minimumFractionDigits: opts.dp ?? 0, maximumFractionDigits: opts.dp ?? 0 });
  return (opts.sign && n>=0 ? '+' : '') + sign + '$' + s;
}
// Migrated sheets sometimes wrote a time-of-day cell as a date serial (e.g.
// "1899-12-30"). Only render values that actually look like a clock time.
function fmtClock(v) {
  const s = String(v == null ? '' : v).trim();
  return /^([01]?\d|2[0-3]):[0-5]\d(\s*[ap]\.?m\.?)?$/i.test(s) ? s : '';
}
function fmtDate(iso, opts={}) {
  if (!iso) return '—';
  const d = new Date(iso + (iso.length === 10 ? 'T12:00:00' : ''));
  if (isNaN(d.getTime())) return iso;
  const monthsShort = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  if (opts.full) return monthsShort[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear();
  return monthsShort[d.getMonth()] + ' ' + d.getDate();
}
function daysBetween(a, b) {
  const da = new Date(a + 'T12:00:00'), db = new Date(b + 'T12:00:00');
  return Math.round((db.getTime() - da.getTime()) / 86400000);
}
function initials(name) {
  if (!name) return '?';
  return name.split(/\s+/).map(w => w[0]).filter(Boolean).slice(0,2).join('').toUpperCase();
}

Object.assign(window, {
  Store, useStore, TODAY,
  getProperty, getPropertyByAddr, getTenant, getTenantsForProperty, getActiveTenants,
  getLedgerForMonth, ensureLedgerForMonth, getLedgerForTenant, dedupeRentLedger, getTxForProperty, untaggedTransactions, getCurrentMonth,
  markPaid, markUnpaid, unmarkPayment, settleReducedRent, autoReconcileRentForMonth, reconcileRentAcrossMonths, advanceStage, changeStage, tagTransaction, tagTransactions, txMonthAlloc, txAppliedMonths, setTxApplyMonths, setTxPnlExclude, setUI,
  daysInCurrentStage, stageBackwardCount,
  addContractor, updateContractor, deleteContractor,
  REFI_STAGES, REFI_STAGE_LABEL, updateRefi, addRefi, deleteRefi,
  nextId, dedupeIds, idRepairLog, deviceTag, markDeleted, wasDeletedOnPurpose,
  getExchange, updateExchange,
  commitImportRows,
  STATUS_LABEL, STATUS_ORDER, STAGE_LABEL_MAP,
  STATUS_TONES, STATUS_TONE, STATUS_TONE_KEYS, SYSTEM_STATUS_INFO,
  getStatuses, getStatus, defaultStatuses, rebuildStatusGlobals,
  addStatus, updateStatus, reorderStatus, deleteStatus, statusUsage,
  UTILITY_TYPES, UTILITY_STATUS, UTILITY_STATUS_TONE, utilitiesSetUp,
  fmtMoney, fmtDate, daysBetween, initials,
  buildIntegrityChecks, getActiveIntegrityChecks, getDismissedIntegrityChecks,
  dismissCheck, restoreCheck, clearAllChecks, focusIssue, takeFocus, liveFocusIds, OVERHEAD_PROJECTS,
  getAutoTagRules, addAutoTagRule, updateAutoTagRule, deleteAutoTagRule,
  moveAutoTagRule, resetAutoTagRules, compileAutoTagRule,
});

// Build the live status globals from current state, and keep them fresh on every
// store change (cheap — ~11 entries) so renames/recolors/reorders show instantly.
rebuildStatusGlobals();
const _origNotify = Store.notify.bind(Store);
Store.notify = function () { rebuildStatusGlobals(); _origNotify(); };

// ── Second window, same computer ──────────────────────────────────────────
// Two tabs share ONE localStorage record while each keeps its own in-memory copy
// of the whole state, so whichever saved last silently overwrote the other one's
// work — the exact loss the multi-machine merge exists to prevent, one layer
// down, and invisible because both tabs still showed their own version.
// With nothing unsaved here, adopt the other tab's write. With unsaved edits,
// send ours instead and let the server's per-row merge reconcile the two.
window.addEventListener('storage', e => {
  if (e.key !== STORAGE_KEY || !e.newValue) return;
  if (window.SyncEngine && SyncEngine.dirty) {
    try {
      if (window.SPSync && SPSync.liveOn()) SPSync.flush();
      else if (window.Sync && Sync.isConfigured() && SyncEngine.autoOn()) SyncEngine.pushNow();
    } catch (err) {}
    return;
  }
  let parsed;
  try { parsed = JSON.parse(e.newValue); } catch (err) { return; }
  const data = parsed && (parsed.data || parsed);
  if (!data || !Array.isArray(data.properties)) return;   // unrecognised shape — leave state alone
  Store.state = Store.ensureShape(data);
  // Deliberately NOT saved back: this state came FROM storage, and writing it
  // again would race the tab that just wrote it. Rebaseline so the sync layer
  // doesn't read the adopted rows as edits made here, then re-render.
  try { if (window.SyncEngine) SyncEngine._initSigs(); } catch (err) {}
  try { if (window.SPSync && SPSync._sigs) SPSync._baseline(); } catch (err) {}
  Store.notify();
});
