// screens/rent-roll.jsx — collection only: who's paid, who hasn't.
// All dollar analysis (net, carrying, P&L) lives on the Rental P&L page.

function RentRollScreen() {
  const store = useStore();
  const [view, setView] = useState('current'); // 'current', 'grid' or 'vacant'
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [paidModal, setPaidModal] = useState(null);
  const [noticeModal, setNoticeModal] = useState(null);

  const month = getCurrentMonth();
  ensureLedgerForMonth(month);
  reconcileRentAcrossMonths();
  const monthLedger = getLedgerForMonth(month);

  // Filter
  let rows = monthLedger.slice();
  rows = rows.filter(r => {
    if (statusFilter !== 'all') {
      if (statusFilter === 'paid' ? (r.status !== 'paid' && r.status !== 'overpaid') : r.status !== statusFilter) return false;
    }
    if (search) {
      const t = getTenant(r.tenantId);
      const p = getProperty(r.propertyId);
      const hay = `${t?.name||''} ${p?.address||''}`.toLowerCase();
      if (!hay.includes(search.toLowerCase())) return false;
    }
    return true;
  });
  // sort: vacate first, late, partial, paid
  const order = { 'vacate-due': 0, 'late': 1, 'partial': 2, 'paid': 3, 'overpaid': 4 };
  rows.sort((a,b) => (order[a.status]||9) - (order[b.status]||9));

  const totalCharge = monthLedger.reduce((a,r) => a + (r.charge || 0), 0);
  const totalPaid = monthLedger.reduce((a,r) => a + (r.paid || 0), 0);
  // Late fees are part of what tenants owe and every row's Owed column includes them,
  // so the Outstanding summary has to as well — it read rent-only, which made the
  // headline disagree with the sum of the column directly beneath it.
  const totalLateFees = monthLedger.reduce((a,r) => a + lateFeeFor(r), 0);
  // A deposit is still HELD until it is actually refunded or withheld, so a tenant who
  // has moved out but not been settled up still counts. Keying off active tenants alone
  // understated the liability the moment someone moved out.
  const depositsUnreturned = (store.tenants || []).filter(t => t.status !== 'active').reduce((a, t) => {
    const d = t.depositReturn;
    const onFile = d && d.depositOnFile != null ? d.depositOnFile : (t.deposit || 0);
    const settled = d ? ((d.refunded || 0) + (d.withheld || 0)) : 0;
    return a + Math.max(0, onFile - settled);
  }, 0);
  const depositsHeld = (store.tenants || []).filter(t => t.status === 'active').reduce((a, t) => a + (t.deposit || 0), 0) + depositsUnreturned;
  const statusCounts = {};
  monthLedger.forEach(r => { statusCounts[r.status] = (statusCounts[r.status]||0)+1; });

  return (
    <div>
      <div className="section-h">
        <div>
          <div className="crumbs">Rent Roll</div>
          <h1>Who's paid, who hasn't</h1>
        </div>
        <div className="row gap-10 items-center">
          <a onClick={() => nav('/rental-pnl')} className="small" style={{cursor: 'pointer'}}>Money analysis → Rental P&L</a>
          <Segmented
            value={view}
            options={[{value:'current', label:'Current month'}, {value:'grid', label:'Year grid'}, {value:'vacant', label:'Not rented yet'}]}
            onChange={setView}/>
        </div>
      </div>

      {/* SUMMARY BAR */}
      <Card className="mb-16">
        <div className="row" style={{padding: '4px 0'}}>
          <div className="stat grow">
            <div className="stat__label">Collected · {fmtMonthLong(month)}</div>
            <div className="stat__value">{fmtMoney(totalPaid)}</div>
            <div className="stat__sub">of {fmtMoney(totalCharge)} rent</div>
          </div>
          <div className="stat stat--brick grow">
            <div className="stat__label">Outstanding</div>
            <div className="stat__value">{fmtMoney(totalCharge - totalPaid + totalLateFees)}</div>
            <div className="stat__sub">{monthLedger.filter(r => (r.paid||0) < r.charge).length} tenants{totalLateFees > 0 ? ' · incl. ' + fmtMoney(totalLateFees) + ' late fees' : ''}</div>
          </div>
          <div className="stat grow">
            <div className="stat__label">Active leases</div>
            <div className="stat__value">{getActiveTenants().length}</div>
            <div className="stat__sub">+ {store.tenants.filter(t => t.status==='prep').length} prepping · {store.tenants.filter(t => t.status==='vacant').length} vacant</div>
          </div>
          <div className="stat grow">
            <div className="stat__label">Deposits held</div>
            <div className="stat__value" style={{color: 'var(--blue-deep)'}}>{fmtMoney(depositsHeld)}</div>
            <div className="stat__sub">refundable — not income{depositsUnreturned > 0 ? ' · incl. ' + fmtMoney(depositsUnreturned) + ' owed back to moved-out tenants' : ''}</div>
          </div>
          <div className="stat grow">
            <div className="stat__label">Vacate notices due</div>
            <div className="stat__value" style={{color: statusCounts['vacate-due'] ? 'var(--brick)' : 'var(--ink-3)'}}>{statusCounts['vacate-due']||0}</div>
            <div className="stat__sub">past day 11 of the month</div>
          </div>
        </div>
      </Card>

      {view === 'current' && (
        <CurrentMonthView rows={rows} monthLedger={monthLedger}
          statusFilter={statusFilter} setStatusFilter={setStatusFilter}
          search={search} setSearch={setSearch}
          onMarkPaid={setPaidModal} onNotice={setNoticeModal}
          statusCounts={statusCounts}/>
      )}

      {view === 'grid' && <YearGridView onMarkPaid={setPaidModal} onNotice={setNoticeModal}/>}
      {view === 'vacant' && <VacantRentalsView />}

      {paidModal && (
        <MarkPaidModal ledgerEntry={paidModal} onClose={() => setPaidModal(null)}/>
      )}
      {noticeModal && (
        <NoticeModal ledgerEntry={noticeModal} onClose={() => setNoticeModal(null)}/>
      )}
    </div>
  );
}

// ────── A: Current month view (dense table) ──────
function CurrentMonthView({ rows, monthLedger, statusFilter, setStatusFilter, search, setSearch, onMarkPaid, onNotice, statusCounts }) {
  const month = getCurrentMonth();
  const [sortKey, setSortKey] = useState('status');
  const [whyRow, setWhyRow] = useState(null);
  const [sortDir, setSortDir] = useState('asc');
  const [confirmUnmark, setConfirmUnmark] = useState(null); // ledger id pending confirm

  function clickHeader(key) {
    if (sortKey === key) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortKey(key); setSortDir(key === 'charge' || key === 'paid' || key === 'owed' ? 'desc' : 'asc'); }
  }
  const statusOrder = { 'vacate-due': 0, 'late': 1, 'partial': 2, 'paid': 3, 'overpaid': 4 };
  const RR_SORT = {
    tenant:   r => (getTenant(r.tenantId)?.name || '').toLowerCase(),
    property: r => (getProperty(r.propertyId)?.address || '').toLowerCase(),
    due:      r => r.month || '',
    charge:   r => r.charge || 0,
    paid:     r => r.paid || 0,
    owed:     r => r.charge - r.paid + lateFeeFor(r),
    source:   r => (r.source || '').toLowerCase(),
    status:   r => statusOrder[r.status] ?? 9,
  };
  const sv = RR_SORT[sortKey] || RR_SORT.status;
  const sortedRows = rows.slice().sort((a,b) => {
    const av = sv(a), bv = sv(b);
    let cmp;
    if (typeof av === 'number' && typeof bv === 'number') cmp = av - bv;
    else cmp = String(av).localeCompare(String(bv));
    return sortDir === 'asc' ? cmp : -cmp;
  });
  const Th = ({ k, label, num }) => (
    <th className={num ? 'num' : ''} style={{cursor: 'pointer', userSelect: 'none'}} onClick={() => clickHeader(k)}>
      {label}{sortKey === k && <span style={{marginLeft: 4, color: 'var(--blue)'}}>{sortDir === 'asc' ? '▲' : '▼'}</span>}
    </th>
  );
  rows = sortedRows;
  return (
    <>
      <Card className="mb-16">
        <div className="card__body row gap-12 items-center wrap">
          <input className="input" placeholder="Search tenant or property…" value={search} onChange={e => setSearch(e.target.value)} style={{flex: '1 1 240px'}}/>
          <Segmented
            value={statusFilter}
            options={[
              {value: 'all', label: `All (${monthLedger.length})`},
              {value: 'upcoming', label: `Due (${statusCounts['upcoming']||0})`},
              {value: 'vacate-due', label: `Vacate due (${statusCounts['vacate-due']||0})`},
              {value: 'late', label: `Late (${statusCounts['late']||0})`},
              {value: 'partial', label: `Partial (${statusCounts['partial']||0})`},
              {value: 'paid', label: `Paid (${(statusCounts['paid']||0) + (statusCounts['overpaid']||0)})`},
            ]}
            onChange={setStatusFilter}/>
          <div className="grow"/>
          <Btn sz="sm" kind="ghost" onClick={() => {
            downloadCSV(`rent-roll-${month}.csv`, monthLedger, [
              { key: 'month', label: 'Month' },
              { key: 'tenant', label: 'Tenant', fn: r => getTenant(r.tenantId)?.name || '' },
              { key: 'property', label: 'Property', fn: r => getProperty(r.propertyId)?.address || '' },
              { key: 'charge', label: 'Charge' },
              { key: 'paid', label: 'Paid' },
              { key: 'paidOn', label: 'Paid on' },
              { key: 'source', label: 'Source' },
              { key: 'status', label: 'Status' },
              { key: 'lateFee', label: 'Late fee', fn: r => lateFeeFor(r) },
            ]);
          }}>⤓ Export</Btn>
        </div>
      </Card>

      <Card>
        <table className="tbl">
          <thead>
            <tr>
              <th style={{width: 30}}></th>
              <Th k="tenant" label="Tenant"/>
              <Th k="property" label="Property"/>
              <Th k="due" label="Due"/>
              <Th k="charge" label="Charge" num/>
              <Th k="paid" label="Paid" num/>
              <Th k="owed" label="Owed" num/>
              <Th k="source" label="Source"/>
              <Th k="status" label="Status"/>
              <th style={{width: 1}}></th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan="10"><Empty title="No tenants match" sub="Try clearing filters."/></td></tr>
            ) : rows.map(r => {
              const t = getTenant(r.tenantId);
              const p = getProperty(r.propertyId);
              const lateFee = lateFeeFor(r);
              const owed = r.charge - r.paid + lateFee;
              const isLate = r.status === 'late' || r.status === 'vacate-due';
              return (<React.Fragment key={r.id}>
                <tr className={isLate ? 'row--late' : ''}>
                  <td><Av name={t?.name}/></td>
                  <td>
                    <div style={{fontWeight: 500, fontSize: 13}}>{t?.name || <span className="dim">—</span>}</div>
                    <div className="addr-sub">{t?.phone || t?.voucher || ''}</div>
                  </td>
                  <td onClick={(e) => { e.stopPropagation(); if (p) nav('/property/'+p.id); }}>
                    <span className="addr" style={{fontSize: 13}}>{p?.address || '—'}</span>
                  </td>
                  <td className="mono small" style={{whiteSpace: 'nowrap'}}>{fmtDate(r.month + '-01')}</td>
                  <td className="num mono">{fmtMoney(r.charge)}</td>
                  <td className="num mono" style={{color: r.paid ? 'var(--sage)' : 'var(--ink-3)'}}>{r.paid ? fmtMoney(r.paid) : '—'}</td>
                  <td className="num mono" style={{color: owed > 0 ? 'var(--brick)' : 'var(--ink-3)'}}>
                    {owed > 0 ? (
                      <div>
                        <div>{fmtMoney(owed)}</div>
                        {lateFee > 0 && (
                          <div className="tiny dim" style={{fontWeight: 400}}>
                            incl. {fmtMoney(lateFee)} fee · <span style={{color: 'var(--blue)', cursor: 'pointer', textDecoration: 'underline'}} onClick={(e) => { e.stopPropagation(); waiveLateFee(r.id, true); }}>waive</span>
                          </div>
                        )}
                        {lateFee === 0 && r.lateFeeWaived && (
                          <div className="tiny dim" style={{fontWeight: 400}}>
                            fee waived · <span style={{color: 'var(--blue)', cursor: 'pointer', textDecoration: 'underline'}} onClick={(e) => { e.stopPropagation(); waiveLateFee(r.id, false); }}>restore</span>
                          </div>
                        )}
                      </div>
                    ) : (r.paid || 0) > r.charge ? (
                      <div className="tiny" style={{fontWeight: 400, color: 'var(--sage)'}}>+{fmtMoney((r.paid || 0) - r.charge)} over</div>
                    ) : (r.lateFeeWaived || r.reducedCharge) ? (
                      <div className="tiny dim" style={{fontWeight: 400}}>{r.reducedCharge ? 'reduced rate' : 'fee waived'}</div>
                    ) : '—'}
                  </td>
                  <td><Tag tone="ghost">{r.source || '—'}</Tag></td>
                  <td><Tag tone={rentStatusTone(r.status)}>{rentStatusLabel(r.status)}</Tag></td>
                  <td>
                    <div className="row gap-6">
                      {r.status !== 'paid' && r.status !== 'overpaid' && (
                        <Btn sz="sm" kind="ghost" onClick={(e) => { e.stopPropagation(); onMarkPaid(r); }}>Mark paid</Btn>
                      )}
                      {((r.paid || 0) > 0 || r.status === 'paid' || r.status === 'overpaid' || r.reducedCharge) && confirmUnmark !== r.id && (
                        <Btn sz="sm" kind="ghost" title="Undo this payment — resets to unpaid" onClick={(e) => { e.stopPropagation(); setConfirmUnmark(r.id); }}>Unmark</Btn>
                      )}
                      {confirmUnmark === r.id && (
                        <>
                          <Btn sz="sm" kind="danger" onClick={(e) => { e.stopPropagation(); unmarkPayment(r.id); setConfirmUnmark(null); }}>Undo payment?</Btn>
                          <Btn sz="sm" kind="ghost" onClick={(e) => { e.stopPropagation(); setConfirmUnmark(null); }}>Keep</Btn>
                        </>
                      )}
                      {r.status === 'vacate-due' && (
                        <Btn sz="sm" kind="danger" onClick={(e) => { e.stopPropagation(); onNotice(r); }}>Notice</Btn>
                      )}
                      {(r.paid || 0) < r.charge && (
                        <Btn sz="sm" kind="ghost" title="Show why a logged rental-income transaction didn't attach to this charge" onClick={(e) => { e.stopPropagation(); setWhyRow(whyRow === r.id ? null : r.id); }}>{whyRow === r.id ? 'Hide' : 'Why unpaid?'}</Btn>
                      )}
                    </div>
                  </td>
                </tr>
                {whyRow === r.id && <MatchDiagnosticRow row={r}/>}
              </React.Fragment>);
            })}
          </tbody>
        </table>
      </Card>
    </>
  );
}

// ────── Match diagnostic: why a logged payment didn't attach ──────
function MatchDiagnosticRow({ row }) {
  const d = explainRentMatch(row);
  const need = row.charge - (row.paid || 0);
  return (
    <tr>
      <td colSpan="10" style={{background: 'var(--paper-2, #f6f4ef)', borderTop: '1px solid var(--rule)', padding: '10px 14px'}}>
        <div className="small" style={{marginBottom: 6}}>
          <strong>Still short {fmtMoney(need)}.</strong> A transaction auto-attaches only when it is income, tagged to this property, in a Rental category, and dated inside {row.month}.
        </div>
        {d.blocked && <div className="small" style={{color: 'var(--brick)', marginBottom: 6}}>{d.blocked}</div>}
        {d.linked.length > 0 && (
          <div className="tiny dim" style={{marginBottom: 6}}>Currently linked: {d.linked.map(t => t.date + ' · ' + fmtMoney(t.amount)).join(' · ')}</div>
        )}
        {d.nearMisses.length === 0 ? (
          <div className="small dim">No rental-income transaction near this month came close to matching. Log the payment in Transactions (tag it to {(getProperty(row.propertyId)?.address || '').split(',')[0]} with a Rental Income category), or use Mark paid.</div>
        ) : (
          <table style={{width: '100%', fontSize: 12}}>
            <tbody>
              {d.nearMisses.map(m => (
                <tr key={m.tx.id}>
                  <td className="mono" style={{padding: '3px 8px 3px 0', whiteSpace: 'nowrap'}}>{m.tx.date}</td>
                  <td style={{padding: '3px 8px 3px 0'}}>{m.tx.desc || <span className="dim">no description</span>}</td>
                  <td className="num mono" style={{padding: '3px 8px 3px 0', whiteSpace: 'nowrap'}}>{fmtMoney(m.amount)}</td>
                  <td style={{padding: '3px 8px 3px 0', color: 'var(--brick)'}}>{m.reasons.join(' · ')}</td>
                  <td style={{padding: '3px 0'}}>
                    {m.claimedBy ? (
                      <span className="tiny dim">applied to {m.claimedBy.month}</span>
                    ) : (
                      <Btn sz="sm" kind="ghost" title="Attach this transaction to this charge" onClick={() => { linkLedgerToTransaction(row.id, m.tx.id); reconcileRentAcrossMonths(); }}>Link anyway</Btn>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </td>
    </tr>
  );
}

// ────── C: Year grid view ──────
// Below ~1100px the side panel drops under the grid instead of squeezing it.
const RG_STYLE = '@media (max-width: 1100px) { .rg-wrap { grid-template-columns: 1fr !important; } }';
// One row per tenant, one box per month. Each box says what actually happened:
// paid (and when), how much is still owed, or what is coming due. Clicking a box
// opens the month on the right: the charge, every payment toward it (with the bank
// transactions they came from), that property's expenses for the month, and the net.
// Payments and expenses can be moved or split across months from there — the same
// month assignment the Rental P&L uses, so both pages always agree.
const RG_LINK = { background: 'none', border: 'none', padding: 0, color: 'var(--blue)', font: 'inherit', fontSize: 11, cursor: 'pointer' };
// Under a line that is one part of a split transaction: the full amount, and a
// "show parts" list of every part (home, category, amount, month counted in).
function RgSplitNote({ tx, slice }) {
  const [open, setOpen] = useState(false);
  if (!tx || slice == null || !tx.splits || tx.splits.length < 2) return null;
  const bankYm = (tx.date || '').slice(0, 7);
  return (
    <div className="tiny" style={{color: 'var(--ink-3)', marginTop: 2}}>
      Split · part of a {fmtMoney(Math.abs(tx.amount || 0))} transaction in {tx.splits.length} parts{' '}
      <button onClick={() => setOpen(!open)} style={RG_LINK}>{open ? 'hide parts' : 'show parts'}</button>
      {open && (
        <div style={{margin: '4px 0 2px', padding: '4px 8px', background: 'var(--paper-2, rgba(0,0,0,0.03))', borderRadius: 4}}>
          {tx.splits.map((sp, i) => {
            const ms = txMonthAlloc(sp.amount, tx.date, sp.applyMonths).map(a => a.ym);
            const moved = ms.length && !(ms.length === 1 && ms[0] === bankYm);
            return (
              <div key={i} style={{display: 'flex', justifyContent: 'space-between', gap: 8, padding: '2px 0', fontWeight: i === slice ? 600 : 400, color: i === slice ? 'var(--ink)' : undefined}}>
                <span style={{minWidth: 0}}>{sp.project || 'No property'} · {sp.category || tx.category || ''}{moved ? ' · counted in ' + ms.map(rgMonthName).join(', ') : ''}{i === slice ? ' (this one)' : ''}</span>
                <span className="mono" style={{whiteSpace: 'nowrap'}}>{fmtMoney(Math.abs(sp.amount || 0))}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
const RG_MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const RG_MON_LONG = ['January','February','March','April','May','June','July','August','September','October','November','December'];
function rgShortDate(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return '';
  const [, m, d] = iso.split('-');
  return RG_MON[parseInt(m, 10) - 1] + ' ' + parseInt(d, 10);
}
function rgMonthName(ym) { const [y, m] = (ym || '').split('-'); return RG_MON_LONG[parseInt(m, 10) - 1] + ' ' + y; }
// Same address match the rent reconciler uses, so the panel lists exactly what it counted.
function rgTaggedTo(p) {
  const addrLower = ((p && p.address) || '').toLowerCase().trim();
  const addrShort = addrLower.split(',')[0].replace(/\s*#\w+\s*$/, '').trim();
  return pj => { const pl = (pj || '').toLowerCase().trim(); return !!pl && !!addrLower && (pl === addrLower || pl.includes(addrShort) || addrLower.includes(pl)); };
}
function rgTenantGroup(t) {
  if (/oxford/i.test((t && t.name) || '')) return 'oxford';
  if (t && (t.voucher || /hcv|voucher|inlivian|housing authority|section 8/i.test((t.source || '') + ' ' + (t.program || '')))) return 'voucher';
  return 'other';
}
// What is still owed on one month's charge (late fee included, like the Current month view).
function rgOwed(r) {
  if (!r || r.status === 'paid' || r.status === 'overpaid' || r.status === 'upcoming') return 0;
  return Math.max(0, totalOwedFor(r));
}
function rgActiveIn(t, ym) {
  if (t.moveIn && t.moveIn.slice(0, 7) > ym) return false;
  if (t.moveOut && t.moveOut.slice(0, 7) < ym) return false;
  return true;
}
// The transactions linked to a rent charge, with the part of each that counts toward it.
function rgPayments(r, p) {
  const ids = (r.linkedTxIds && r.linkedTxIds.length) ? r.linkedTxIds : (r.linkedTxId ? [r.linkedTxId] : []);
  const tagged = rgTaggedTo(p);
  const txById = new Map((Store.state.transactions || []).map(t => [t.id, t]));
  const out = [];
  ids.forEach(id => {
    const tx = txById.get(id);
    if (!tx) return;
    const bankYm = (tx.date || '').slice(0, 7);
    // A split transaction shows one line per part that lands on this home, so each
    // part can be seen, and moved to its own month, on its own.
    if (tx.splits && tx.splits.length) {
      tx.splits.forEach((sp, i) => {
        if (!tagged(sp.project) || !isRentPaymentCat(sp.category || tx.category || '', sp.pnlExclude) || !(sp.amount > 0)) return;
        const alloc = txMonthAlloc(sp.amount, tx.date, sp.applyMonths);
        const amt = alloc.filter(a => a.ym === r.month).reduce((s, a) => s + a.amount, 0);
        if (amt > 0) out.push({ tx, amt, slice: i, total: sp.amount, alloc, bankYm });
      });
      return;
    }
    const amt = txRentAmtForMonth(tx, tagged, r.month);
    if (!amt) return;
    const alloc = txMonthAlloc(tx.amount || 0, tx.date, tx.applyMonths);
    out.push({ tx, amt, slice: null, total: tx.amount || 0, alloc, bankYm });
  });
  return out.sort((a, b) => (a.tx.date || '').localeCompare(b.tx.date || ''));
}
// Expenses for one property in one month: rental-category charges plus the recurring
// carrying costs (mortgage, taxes, insurance, HOA) — the same figures as the Rental P&L.
function rgExpenses(p, ym, pnlYear) {
  const m = pnlYear && pnlYear.months ? pnlYear.months.find(x => x.ym === ym) : null;
  const lines = (typeof pnlRentalTx === 'function' ? pnlRentalTx(p) : []).filter(x => x.ym === ym && x.amount < 0 && !x.excluded);
  return {
    lines,
    carry: m ? (m.carry || 0) : 0,
    carryDetail: m ? (m.carryDetail || []) : [],
    escrowSkipped: m ? (m.escrowSkipped || []) : [],
    owned: m ? !!m.owned : false,
    total: lines.reduce((a, x) => a - x.amount, 0) + (m ? (m.carry || 0) : 0),
  };
}
function rgOpenTransactions(ids, label) {
  if (ids && ids.length && typeof focusIssue === 'function') focusIssue({ title: label, route: '/transactions', focus: { type: 'transactions', ids } });
  else nav('/transactions');
}
function rgPropertyTxIds(p, ym) {
  const tagged = rgTaggedTo(p);
  return (Store.state.transactions || []).filter(t => {
    const onProp = (t.splits && t.splits.length) ? t.splits.some(sp => tagged(sp.project)) : tagged(t.project);
    return onProp && txAppliedMonths(t).has(ym);
  }).map(t => t.id);
}

// The property's recurring costs (mortgage, HOA, taxes, insurance) for one month.
// Click to see each one and why it does or doesn't count; "Edit" opens the same
// editor the Rental P&L uses, which saves to the property itself.
function RgRecurring({ p, ym, exp, rowStyle }) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  if (!p) return null;
  const c = typeof pnlCarryingFor === 'function' ? pnlCarryingFor(p, ym) : {};
  const types = typeof PNL_CARRY_TYPES !== 'undefined' ? PNL_CARRY_TYPES : [];
  const set = types.filter(t => (Number(c[t.key]) || 0) > 0);
  const note = t => exp.carryDetail.includes(t.label) ? null
    : exp.escrowSkipped.includes(t.label) ? 'Paid inside the mortgage (escrow), not counted twice'
    : !exp.owned ? 'Not counted: the property was not owned this month'
    : 'Not counted: the actual charge this month is listed below';
  return (
    <React.Fragment>
      <div style={rowStyle}>
        <button onClick={() => setOpen(o => !o)} style={{background: 'none', border: 'none', padding: 0, textAlign: 'left', font: 'inherit', cursor: 'pointer', color: 'inherit', minWidth: 0}}>
          <div>{open ? '▾' : '▸'} Recurring costs</div>
          <div className="tiny dim">{set.length ? (exp.carryDetail.join(', ') || 'None counted this month') : 'Not set up for this property'}</div>
        </button>
        <div className="mono" style={{color: exp.carry ? 'var(--brick)' : 'var(--ink-3)', whiteSpace: 'nowrap'}}>{fmtMoney(exp.carry)}</div>
      </div>
      {open && (
        <div style={{background: 'var(--paper-3)', borderRadius: 6, padding: '8px 10px', margin: '0 0 8px', fontSize: 12}}>
          {set.length === 0 && <div className="dim">No mortgage, HOA, taxes or insurance saved on this property yet.</div>}
          {set.map(t => {
            const n = note(t);
            return (
              <div key={t.key} style={{display: 'flex', justifyContent: 'space-between', gap: 8, padding: '4px 0'}}>
                <div style={{minWidth: 0}}>
                  <div style={{color: n ? 'var(--ink-3)' : 'var(--ink)'}}>{t.label}</div>
                  {n && <div className="tiny dim">{n}</div>}
                </div>
                <div className="mono" style={{whiteSpace: 'nowrap', color: n ? 'var(--ink-3)' : 'var(--brick)', textDecoration: n ? 'line-through' : 'none'}}>{fmtMoney(Number(c[t.key]) || 0)}/mo</div>
              </div>
            );
          })}
          <div className="row gap-8 items-center" style={{marginTop: 6}}>
            <Btn sz="sm" onClick={() => setEditing(true)}>{set.length ? 'Edit recurring costs' : 'Set up recurring costs'}</Btn>
            <span className="tiny dim">Saved on the property · also used by the Rental P&L</span>
          </div>
        </div>
      )}
      {editing && typeof CarryingEditor === 'function' && <CarryingEditor p={p} onClose={() => setEditing(false)}/>}
    </React.Fragment>
  );
}

const RG_CELL = {
  paid:    { cls: 'sage',  word: 'Paid' },
  partial: { cls: 'ochre', word: 'Owes' },
  late:    { cls: 'brick', word: 'Owes' },
  due:     { cls: 'blue',  word: 'Due' },
};
function RgCell({ kind, top, bottom, selected, onClick, title }) {
  const tone = {
    sage:  { bg: 'var(--sage-soft)',  fg: 'var(--sage)',  bd: '#b9cba8' },
    ochre: { bg: 'var(--ochre-soft)', fg: 'var(--ochre)', bd: '#d9b780' },
    brick: { bg: 'var(--brick-soft)', fg: 'var(--brick)', bd: '#d8a89e' },
    blue:  { bg: 'var(--blue-tint)',  fg: 'var(--blue)',  bd: 'var(--blue-soft)' },
  }[kind];
  return (
    <button onClick={onClick} title={title} style={{
      width: 58, height: 40, margin: '0 auto', borderRadius: 5, cursor: 'pointer', padding: 0,
      background: tone.bg, color: tone.fg, border: '1px solid ' + tone.bd,
      outline: selected ? '2px solid var(--ink)' : 'none', outlineOffset: 2,
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      font: 'inherit', fontSize: 10.5, lineHeight: 1.15,
    }}>
      <span>{top}</span>
      <span style={{fontFamily: 'IBM Plex Mono, monospace', fontWeight: 600, fontSize: 11}}>{bottom}</span>
    </button>
  );
}

function YearGridView({ onMarkPaid, onNotice }) {
  const store = useStore();
  const today = TODAY();
  const curYm = today.slice(0, 7);
  const [year, setYear] = useState(today.slice(0, 4));
  const [group, setGroup] = useState('all');
  const [sel, setSel] = useState(null);           // { tenantId, ym }
  const [applyRow, setApplyRow] = useState(null);  // row for ApplyMonthModal
  const months = RG_MON.map((_, i) => year + '-' + String(i + 1).padStart(2, '0'));

  // One ledger row per tenant + month (the fullest one if a sync ever doubled it).
  const map = {};
  (store.rentLedger || []).forEach(r => {
    const ym = (r.month || '').slice(0, 7);
    if (ym.slice(0, 4) !== year) return;
    const k = r.tenantId + '|' + ym;
    if (!map[k] || (r.paid || 0) > (map[k].paid || 0)) map[k] = r;
  });
  const withRows = new Set(Object.keys(map).map(k => k.split('|')[0]));
  const yearEnd = year + '-12', yearStart = year + '-01';
  let tenants = (store.tenants || []).filter(t =>
    withRows.has(t.id) ||
    (t.status === 'active' && (t.rent || 0) > 0 && !(t.moveIn && t.moveIn.slice(0, 7) > yearEnd) && !(t.moveOut && t.moveOut.slice(0, 7) < yearStart)));
  const counts = { all: tenants.length, oxford: 0, voucher: 0, other: 0 };
  tenants.forEach(t => { counts[rgTenantGroup(t)]++; });
  if (group !== 'all') tenants = tenants.filter(t => rgTenantGroup(t) === group);
  tenants.sort((a, b) => ((a.status === 'active' ? 0 : 1) - (b.status === 'active' ? 0 : 1)) || (a.name || '').localeCompare(b.name || ''));

  // Rental P&L figures per property for this year (expenses + carrying), computed once.
  const pnlByProp = {};
  const pnlFor = p => {
    if (!p) return null;
    if (!(p.id in pnlByProp)) { try { pnlByProp[p.id] = typeof pnlPropertyYear === 'function' ? pnlPropertyYear(p, parseInt(year, 10)) : null; } catch (e) { pnlByProp[p.id] = null; } }
    return pnlByProp[p.id];
  };

  const owedFor = t => months.filter(ym => ym <= curYm).reduce((a, ym) => a + rgOwed(map[t.id + '|' + ym]), 0);
  const totalOwed = tenants.reduce((a, t) => a + owedFor(t), 0);

  // Bottom rows: rent collected, expenses (unique properties), net.
  const shownProps = [...new Set(tenants.map(t => t.propertyId))].map(id => getProperty(id)).filter(Boolean);
  const monthTotals = months.map(ym => {
    if (ym > curYm) return null;
    let charged = 0, got = 0;
    tenants.forEach(t => { const r = map[t.id + '|' + ym]; if (r) { charged += r.charge || 0; got += r.paid || 0; } });
    if (!charged && !got) return null;
    const exp = shownProps.reduce((a, p) => a + rgExpenses(p, ym, pnlFor(p)).total, 0);
    return { charged, got, exp, net: got - exp };
  });

  // Default selection: the first box in the current month that still owes money.
  const selKey = sel ? sel.tenantId + '|' + sel.ym : null;
  const selTenant = sel ? (store.tenants || []).find(t => t.id === sel.tenantId) : null;
  const selRow = selKey ? map[selKey] : null;

  function cellFor(t, ym) {
    const r = map[t.id + '|' + ym];
    const isSel = selKey === t.id + '|' + ym;
    const pick = () => setSel({ tenantId: t.id, ym });
    if (r) {
      if (r.status === 'paid' || r.status === 'overpaid')
        return <RgCell kind="sage" top={r.status === 'overpaid' ? 'Overpaid' : 'Paid'} bottom={rgShortDate(r.paidOn) || fmtMoney(r.paid)} selected={isSel} onClick={pick} title={'Paid ' + fmtMoney(r.paid) + ' of ' + fmtMoney(r.charge)}/>;
      const sp8 = typeof rentSplitFor === 'function' ? rentSplitFor(r) : null;
      if (sp8 && sp8.tenantPaid >= sp8.tenantPart - 0.005 && sp8.phaPaid < sp8.phaPart - 0.005 && (r.paid || 0) > 0 && (r.paid || 0) < (r.charge || 0) - 0.005)
        return <RgCell kind="blue" top="HA owes" bottom={fmtMoney(Math.min(sp8.phaPart - sp8.phaPaid, (r.charge || 0) - (r.paid || 0)))} selected={isSel} onClick={pick} title={'Tenant share paid · housing authority still owes ' + fmtMoney(sp8.phaPart - sp8.phaPaid)}/>;
      if (r.status === 'upcoming' && !(r.paid > 0))
        return <RgCell kind="blue" top="Due" bottom={fmtMoney(r.charge)} selected={isSel} onClick={pick} title={'Due ' + fmtMoney(r.charge)}/>;
      const owed = rgOwed(r) || Math.max(0, (r.charge || 0) - (r.paid || 0));
      // Nothing left to collect (a $0 or fully covered charge): it reads as paid, not "Owes $0".
      if (owed <= 0.005 && (r.paid || 0) > 0)
        return <RgCell kind="sage" top="Paid" bottom={rgShortDate(r.paidOn) || fmtMoney(r.paid)} selected={isSel} onClick={pick} title={'Paid ' + fmtMoney(r.paid)}/>;
      if (owed <= 0.005)
        return <button onClick={pick} title="Charge recorded as $0" style={{width: 58, height: 40, margin: '0 auto', borderRadius: 5, border: '1px dashed var(--rule)', background: 'none', color: 'var(--ink-3)', cursor: 'pointer', font: 'inherit', outline: isSel ? '2px solid var(--ink)' : 'none', outlineOffset: 2}}>$0</button>;
      return <RgCell kind={(r.paid || 0) > 0 ? 'ochre' : 'brick'} top="Owes" bottom={fmtMoney(owed)} selected={isSel} onClick={pick} title={'Paid ' + fmtMoney(r.paid || 0) + ' of ' + fmtMoney(r.charge)}/>;
    }
    if (ym <= curYm && rgActiveIn(t, ym) && t.status === 'active')
      return <div title="No rent charge recorded this month" style={{width: 58, height: 40, margin: '0 auto', borderRadius: 5, border: '1px dashed var(--rule)', color: 'var(--ink-3)', display: 'flex', alignItems: 'center', justifyContent: 'center'}}>—</div>;
    return <span style={{color: 'var(--ink-4, #b9b09f)'}}>·</span>;
  }

  const th = { padding: '10px 2px', textAlign: 'center' };
  const totTd = { padding: '8px 2px', textAlign: 'center', fontSize: 11, borderTop: '1px solid var(--rule-soft)' };

  return (
    <div style={{display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 330px', gap: 16, alignItems: 'start'}} className="rg-wrap">
      <style>{RG_STYLE}</style>
      <Card>
        <CardHead title={`${year} · monthly grid`}
          right={
            <div className="row gap-12 items-center wrap">
              <Segmented value={group} onChange={setGroup} options={[
                { value: 'all', label: `All (${counts.all})` },
                { value: 'oxford', label: `Oxford Houses (${counts.oxford})` },
                { value: 'voucher', label: `Voucher (${counts.voucher})` },
                { value: 'other', label: `Other (${counts.other})` },
              ]}/>
              <span className="row gap-6 items-center">
                <span className="up dim" style={{fontSize: 11}}>Still owed</span>
                <span className="mono" style={{fontWeight: 700, color: totalOwed ? 'var(--brick)' : 'var(--ink-3)'}}>{fmtMoney(totalOwed)}</span>
              </span>
              <span className="row gap-4 items-center">
                <Btn sz="sm" kind="ghost" onClick={() => { setYear(y => String(parseInt(y, 10) - 1)); setSel(null); }}>←</Btn>
                <span className="serif" style={{fontSize: 15}}>{year}</span>
                <Btn sz="sm" kind="ghost" onClick={() => { setYear(y => String(parseInt(y, 10) + 1)); setSel(null); }}>→</Btn>
              </span>
            </div>
          }/>
        <div style={{overflowX: 'auto'}}>
          <table style={{borderCollapse: 'separate', borderSpacing: 0, width: '100%', minWidth: 960}}>
            <thead>
              <tr>
                <th className="up dim" style={{...th, textAlign: 'left', paddingLeft: 14}}>Tenant</th>
                <th className="up dim" style={th}>Rent</th>
                {months.map((ym, i) => (
                  <th key={ym} className="up" style={{...th, color: ym === curYm ? 'var(--blue)' : 'var(--ink-3)', fontWeight: ym === curYm ? 700 : 500}}>{RG_MON[i]}</th>
                ))}
                <th className="up dim" style={{...th, textAlign: 'right', paddingRight: 14}}>Owed</th>
              </tr>
            </thead>
            <tbody>
              {tenants.length === 0 && (
                <tr><td colSpan={15}><Empty icon="○" title="No tenants here" sub={group === 'all' ? 'No rent was charged in ' + year + '.' : 'No tenants in this group for ' + year + '.'}/></td></tr>
              )}
              {tenants.map(t => {
                const owed = owedFor(t);
                const p = getProperty(t.propertyId);
                return (
                  <tr key={t.id}>
                    <td style={{padding: '10px 8px 10px 14px', borderTop: '1px solid var(--rule-soft)', whiteSpace: 'nowrap', maxWidth: 230, overflow: 'hidden', textOverflow: 'ellipsis'}}>
                      <div style={{fontSize: 13, fontWeight: 500}}>{t.name}{t.status !== 'active' && <span className="dim" style={{fontWeight: 400}}> · moved out</span>}</div>
                      <div className="addr-sub" style={{overflow: 'hidden', textOverflow: 'ellipsis'}}>{(p && p.address) || ''}</div>
                    </td>
                    <td className="mono small" style={{borderTop: '1px solid var(--rule-soft)', textAlign: 'center'}}>{fmtMoney(t.rent)}</td>
                    {months.map(ym => <td key={ym} style={{padding: '6px 2px', borderTop: '1px solid var(--rule-soft)', textAlign: 'center'}}>{cellFor(t, ym)}</td>)}
                    <td className="mono" style={{borderTop: '1px solid var(--rule-soft)', textAlign: 'right', paddingRight: 14, fontWeight: owed ? 700 : 400, color: owed ? 'var(--brick)' : 'var(--ink-3)', whiteSpace: 'nowrap'}}>{fmtMoney(owed)}</td>
                  </tr>
                );
              })}
              {tenants.length > 0 && (
                <React.Fragment>
                  <tr style={{background: 'var(--paper-3)'}}>
                    <td style={{...totTd, textAlign: 'left', paddingLeft: 14, fontWeight: 600, fontSize: 12}}>Rent collected</td><td style={totTd}></td>
                    {monthTotals.map((m, i) => <td key={i} style={totTd}>{m && <React.Fragment><div>{fmtMoney(m.got)}</div><div className="dim">of {fmtMoney(m.charged)}</div></React.Fragment>}</td>)}
                    <td style={{...totTd, textAlign: 'right', paddingRight: 14}}></td>
                  </tr>
                  <tr style={{background: 'var(--paper-3)'}}>
                    <td style={{...totTd, textAlign: 'left', paddingLeft: 14, fontWeight: 600, fontSize: 12}} title="Rental-category charges plus recurring costs (mortgage, taxes, insurance, HOA) — same as the Rental P&L">Expenses</td><td style={totTd}></td>
                    {monthTotals.map((m, i) => <td key={i} style={{...totTd, color: 'var(--brick)'}}>{m && fmtMoney(m.exp)}</td>)}
                    <td style={totTd}></td>
                  </tr>
                  <tr style={{background: 'var(--paper-3)'}}>
                    <td style={{...totTd, textAlign: 'left', paddingLeft: 14, fontWeight: 700, fontSize: 12}}>Net</td><td style={totTd}></td>
                    {monthTotals.map((m, i) => <td key={i} style={{...totTd, fontWeight: 700, color: m && m.net < 0 ? 'var(--brick)' : 'var(--sage)'}}>{m && fmtMoney(m.net)}</td>)}
                    <td style={totTd}></td>
                  </tr>
                </React.Fragment>
              )}
            </tbody>
          </table>
        </div>
        <div className="card__body" style={{borderTop: '1px solid var(--rule)', padding: '12px 14px'}}>
          <div className="row gap-12 wrap items-center">
            <Tag tone="sage">Paid · date paid</Tag>
            <Tag tone="ochre">Partly paid · still owed</Tag>
            <Tag tone="brick">Unpaid · still owed</Tag>
            <Tag tone="blue">Coming due</Tag>
            <Tag tone="ghost">— No charge recorded</Tag>
            <div className="grow"/>
            <span className="small dim">Click a box for payments, bank transactions and expenses</span>
          </div>
        </div>
      </Card>

      <Card style={{position: 'sticky', top: 12}}>
        {!selTenant ? (
          <div className="card__body">
            <Empty icon="☰" title="Pick a month" sub="Click any colored box to see the charge, the payments and bank transactions behind it, and that property's expenses."/>
          </div>
        ) : (
          <RgMonthPanel key={sel.tenantId + '|' + sel.ym} tenant={selTenant} ym={sel.ym} row={selRow} pnl={pnlFor(getProperty(selTenant.propertyId))}
            onMarkPaid={onMarkPaid} onNotice={onNotice} onApply={setApplyRow}/>
        )}
      </Card>

      {applyRow && typeof ApplyMonthModal === 'function' && <ApplyMonthModal row={applyRow} onClose={() => setApplyRow(null)}/>}
    </div>
  );
}

function RgMonthPanel({ tenant, ym, row, pnl, onMarkPaid, onNotice, onApply }) {
  const p = getProperty(tenant.propertyId);
  const pays = row && p ? rgPayments(row, p) : [];
  const exp = p ? rgExpenses(p, ym, pnl) : { lines: [], carry: 0, carryDetail: [], total: 0 };
  const charge = row ? (row.charge || 0) : 0;
  const paid = row ? (row.paid || 0) : 0;
  const owed = row ? (row.status === 'upcoming' && !(paid > 0) ? charge : rgOwed(row)) : 0;
  const status = !row ? null : (row.status === 'paid' || row.status === 'overpaid' || (owed <= 0.005 && paid > 0)) ? ['Paid', 'sage'] : row.status === 'upcoming' && !(paid > 0) ? ['Coming due', 'blue'] : owed <= 0.005 ? ['No charge', 'ghost'] : paid > 0 ? ['Partly paid', 'ochre'] : ['Unpaid', 'brick'];
  const split = row && typeof rentSplitFor === 'function' ? rentSplitFor(row) : null;
  const waitingOnPha = !!(split && paid > 0 && paid < charge - 0.005 && split.tenantPaid >= split.tenantPart - 0.005 && split.phaPaid < split.phaPart - 0.005);
  if (waitingOnPha && status) status[0] = 'Waiting on housing authority', status[1] = 'blue';
  const pr = row && typeof prorationFor === 'function' ? prorationFor(tenant, ym) : null;
  const isProrated = !!(row && row.prorateDays);
  const adjusted = !!(row && !isProrated && row.originalCharge != null && Math.abs(row.originalCharge - charge) > 0.005);
  const moveText = pr ? (pr.reason === 'moveOut' ? 'Moved out ' + rgShortDate(tenant.moveOut) : 'Moved in ' + rgShortDate(tenant.moveIn) + (pr.reason === 'both' ? ', out ' + rgShortDate(tenant.moveOut) : '')) : '';
  const fullRent = row ? (row.originalCharge != null ? row.originalCharge : charge) : 0;
  const [editAmt, setEditAmt] = useState(null);   // { charge, tenant, pha } while editing
  const lateFee = row ? lateFeeFor(row) : 0;
  // Rent counted in this month for this address (what the Rental P&L shows) that is not
  // matched to this tenant yet — e.g. a payment moved here from another month, or one
  // the auto-match skipped because two tenants are active on the same address.
  const linkedSet = new Set(pays.map(x => x.tx.id));
  const otherRows = (Store.state.rentLedger || []).filter(x => x.propertyId === tenant.propertyId && (x.month || '').slice(0, 7) === ym && x.id !== (row && row.id));
  const usedBy = id => { const o = otherRows.find(x => (x.linkedTxIds || []).includes(id) || x.linkedTxId === id); return o ? getTenant(o.tenantId) : null; };
  const unlinked = row && p ? (Store.state.transactions || []).map(tx => ({ tx, amt: txRentAmtForMonth(tx, rgTaggedTo(p), ym) }))
    .filter(x => x.amt > 0 && !linkedSet.has(x.tx.id)).map(x => ({ ...x, other: usedBy(x.tx.id) })) : [];
  const otherActive = (Store.state.tenants || []).filter(x => x.propertyId === tenant.propertyId && x.status === 'active' && x.id !== tenant.id);
  const net = paid - exp.total;
  const linkedPaid = pays.reduce((a, x) => a + x.amt, 0);
  const sec = { padding: '12px 14px', borderTop: '1px solid var(--rule-soft)' };
  const line = { display: 'flex', justifyContent: 'space-between', gap: 10, padding: '4px 0' };
  const item = { display: 'flex', justifyContent: 'space-between', gap: 8, padding: '8px 0', borderTop: '1px dashed var(--rule-soft)', fontSize: 13 };
  const allTxIds = [...new Set(pays.map(x => x.tx.id).concat(exp.lines.map(x => x.txId)))];

  return (
    <div>
      <div className="card__head" style={{display: 'block'}}>
        <div className="up dim" style={{fontSize: 11}}>{rgMonthName(ym)}</div>
        <h3 style={{margin: '2px 0 0'}}>{tenant.name}</h3>
        <div className="addr-sub">{(p && p.address) || ''}</div>
      </div>

      {!row ? (
        <div style={sec}><div className="small dim">No rent charge was recorded for this month.</div></div>
      ) : (
        <div style={{...sec, borderTop: 0}}>
          <Tag tone={status[1]}>{status[0]}</Tag>
          <div style={{...line, marginTop: 10}}>
            <span>Rent charged{isProrated && <span className="tiny dim"> · prorated</span>}{adjusted && <span className="tiny dim"> · adjusted</span>}</span>
            <span className="mono">{fmtMoney(charge)}</span>
          </div>
          {isProrated && (
            <div className="tiny dim" style={{marginTop: -2}}>
              {moveText ? moveText + ' · ' : ''}{row.prorateDays} of {row.prorateDim} days of {fmtMoney(fullRent)}
              {' · '}<button onClick={() => resetLedgerCharge(row.id)} style={RG_LINK}>Undo</button>
            </div>
          )}
          {adjusted && <div className="tiny dim" style={{marginTop: -2}}>Full rent {fmtMoney(fullRent)} · <button onClick={() => resetLedgerCharge(row.id)} style={RG_LINK}>Reset</button></div>}
          {!isProrated && !adjusted && pr && (
            <div style={{background: 'var(--blue-tint)', borderRadius: 6, padding: '8px 10px', margin: '6px 0', fontSize: 12}}>
              <div>{moveText}: charge {pr.days} of {pr.dim} days?</div>
              <div className="row gap-8 items-center" style={{marginTop: 4}}>
                <Btn sz="sm" kind="primary" onClick={() => prorateLedger(row.id)}>Prorate to {fmtMoney(Math.round(fullRent * pr.factor * 100) / 100)}</Btn>
                {split && <span className="tiny dim">Both shares prorate the same way</span>}
              </div>
            </div>
          )}
          {lateFee > 0 && <div style={line}><span>Late fee · <button onClick={() => waiveLateFee(row.id, true)} style={RG_LINK}>Waive</button></span><span className="mono">{fmtMoney(lateFee)}</span></div>}
          {row.lateFeeWaived && <div style={line}><span className="dim">Late fee waived · <button onClick={() => waiveLateFee(row.id, false)} style={RG_LINK}>Restore</button></span><span className="mono dim">$0</span></div>}
          <div style={line}><span>Paid so far</span><span className="mono">{fmtMoney(paid)}</span></div>
          {split && (
            <div style={{background: 'var(--paper-3)', borderRadius: 6, padding: '8px 10px', margin: '6px 0', fontSize: 12}}>
              <div className="up dim" style={{fontSize: 10, marginBottom: 4}}>Section 8 split</div>
              {[['Tenant share', split.tenantPart, split.tenantPaid], ['Housing authority', split.phaPart, split.phaPaid]].map(([label, part, got]) => (
                <div key={label} style={{display: 'flex', justifyContent: 'space-between', gap: 8, padding: '3px 0'}}>
                  <span>{label} <span className="mono">{fmtMoney(part)}</span></span>
                  <span className="mono" style={{color: got >= part - 0.005 ? 'var(--sage)' : got > 0 ? 'var(--ochre)' : 'var(--ink-3)'}}>
                    {got >= part - 0.005 ? 'Paid' : got > 0 ? fmtMoney(got) + ' paid' : 'Waiting'}
                  </span>
                </div>
              ))}
              {split.tenantPaid > split.tenantPart + 0.005 && <div className="tiny" style={{color: 'var(--blue)', marginTop: 2}}>Tenant paid {fmtMoney(split.tenantPaid - split.tenantPart)} more than their share</div>}
              <div className="tiny dim" style={{marginTop: 2}}>Late fees only apply to the tenant share.</div>
            </div>
          )}
          {editAmt ? (
            <div style={{background: 'var(--paper-3)', borderRadius: 6, padding: '8px 10px', margin: '6px 0', fontSize: 12}}>
              <label className="row gap-8 items-center" style={{justifyContent: 'space-between', padding: '3px 0'}}>Rent charged
                <input className="input mono" type="number" step="0.01" value={editAmt.charge} onChange={e => setEditAmt({...editAmt, charge: e.target.value})} style={{width: 110, minWidth: 0}}/></label>
              {split && <React.Fragment>
                <label className="row gap-8 items-center" style={{justifyContent: 'space-between', padding: '3px 0'}}>Tenant share
                  <input className="input mono" type="number" step="0.01" value={editAmt.tenant} onChange={e => setEditAmt({...editAmt, tenant: e.target.value, charge: String(Math.round(((parseFloat(e.target.value) || 0) + (parseFloat(editAmt.pha) || 0)) * 100) / 100)})} style={{width: 110, minWidth: 0}}/></label>
                <label className="row gap-8 items-center" style={{justifyContent: 'space-between', padding: '3px 0'}}>Housing authority share
                  <input className="input mono" type="number" step="0.01" value={editAmt.pha} onChange={e => setEditAmt({...editAmt, pha: e.target.value, charge: String(Math.round(((parseFloat(editAmt.tenant) || 0) + (parseFloat(e.target.value) || 0)) * 100) / 100)})} style={{width: 110, minWidth: 0}}/></label>
              </React.Fragment>}
              <div className="row gap-8" style={{marginTop: 6}}>
                <Btn sz="sm" kind="primary" disabled={!(parseFloat(editAmt.charge) >= 0)} onClick={() => {
                  setLedgerAmounts(row.id, split
                    ? { charge: parseFloat(editAmt.charge) || 0, tenantPart: parseFloat(editAmt.tenant) || 0, phaPart: parseFloat(editAmt.pha) || 0 }
                    : { charge: parseFloat(editAmt.charge) || 0 });
                  setEditAmt(null);
                }}>Save</Btn>
                <Btn sz="sm" kind="ghost" onClick={() => setEditAmt(null)}>Cancel</Btn>
              </div>
            </div>
          ) : (
            <button onClick={() => setEditAmt({ charge: String(charge), tenant: split ? String(split.tenantPart) : '', pha: split ? String(split.phaPart) : '' })} style={RG_LINK}>Adjust amounts</button>
          )}
          <div style={{...line, borderTop: '1px solid var(--rule-soft)', marginTop: 4, paddingTop: 8, alignItems: 'baseline'}}>
            <b>Still owed</b>
            <span className="mono" style={{fontSize: 24, fontWeight: 500, color: owed && status[1] !== 'blue' ? 'var(--brick)' : 'var(--ink)'}}>{fmtMoney(owed)}</span>
          </div>
        </div>
      )}

      <div style={sec}>
        <div className="up dim" style={{fontSize: 11, marginBottom: 2}}>Payments and bank transactions</div>
        {pays.length === 0 && !(paid > 0) && <div className="small dim" style={{padding: '6px 0'}}>No payments matched to this month yet.</div>}
        {pays.map(x => {
          const others = x.alloc.filter(a => a.ym !== ym);
          return (
            <div key={x.tx.id + '-' + x.slice} style={item}>
              <div style={{minWidth: 0}}>
                <div>{rgShortDate(x.tx.date)} <span className="dim" style={{fontSize: 11}}>· bank deposit</span>
                  {split && (() => { const who = rentPayerFor(row, x.tx); return (
                    <span className="tiny"> · <Tag tone={who === 'pha' ? 'blue' : 'ghost'}>{who === 'pha' ? 'Housing authority' : 'Tenant'}</Tag>{' '}
                      <button onClick={() => setRentPayer(row.id, x.tx.id, who === 'pha' ? 'tenant' : 'pha')} style={RG_LINK}>switch</button></span>
                  ); })()}
                </div>
                <div className="tiny dim" style={{overflowWrap: 'anywhere'}}>{x.tx.desc || x.tx.payee || ''}</div>
                {x.bankYm !== ym && <div className="tiny" style={{color: 'var(--blue)'}}>Received in {rgMonthName(x.bankYm)}, counted here</div>}
                {others.length > 0 && <div className="tiny" style={{color: 'var(--blue)'}}>Part of a {fmtMoney(x.total)} payment · also counted in {others.map(a => rgMonthName(a.ym)).join(', ')}</div>}
                <RgSplitNote tx={x.tx} slice={x.slice}/>
                <div className="row gap-12">
                  <button onClick={() => rgOpenTransactions([x.tx.id], 'Payment ' + rgShortDate(x.tx.date) + ' · ' + tenant.name)} style={{background: 'none', border: 'none', padding: 0, marginTop: 3, color: 'var(--blue)', font: 'inherit', fontSize: 11, cursor: 'pointer'}}>Open transaction</button>
                  <button onClick={() => onApply({ txId: x.tx.id, slice: x.slice, total: x.total, date: x.tx.date, desc: x.tx.desc || x.tx.payee || '' })} style={{background: 'none', border: 'none', padding: 0, marginTop: 3, color: 'var(--blue)', font: 'inherit', fontSize: 11, cursor: 'pointer'}}>Move or split across months</button>
                </div>
              </div>
              <div className="mono" style={{whiteSpace: 'nowrap', color: 'var(--sage)'}}>+{fmtMoney(x.amt)}</div>
            </div>
          );
        })}
        {unlinked.length > 0 && (
          <div style={{background: 'var(--ochre-soft)', borderRadius: 6, padding: '8px 10px', margin: '8px 0', fontSize: 12}}>
            <div style={{fontWeight: 600, marginBottom: 4}}>Rent counted in this month but not matched to {tenant.name}</div>
            {unlinked.map(x => (
              <div key={x.tx.id} style={{display: 'flex', justifyContent: 'space-between', gap: 8, padding: '6px 0', borderTop: '1px dashed #d9b780'}}>
                <div style={{minWidth: 0}}>
                  <div>{rgShortDate(x.tx.date)} · <span style={{overflowWrap: 'anywhere'}}>{x.tx.desc || x.tx.payee || ''}</span></div>
                  {(x.tx.date || '').slice(0, 7) !== ym && <div className="tiny" style={{color: 'var(--blue)'}}>Moved here from {rgMonthName((x.tx.date || '').slice(0, 7))}</div>}
                  {x.other && <div className="tiny dim">Already counted for {x.other.name}</div>}
                  <div className="row gap-12">
                    <button onClick={() => { linkLedgerToTransaction(row.id, x.tx.id); reconcileRentAcrossMonths(); }} style={RG_LINK}>Count toward this month</button>
                    <button onClick={() => rgOpenTransactions([x.tx.id], 'Payment ' + rgShortDate(x.tx.date) + ' · ' + ((p && p.address) || ''))} style={RG_LINK}>Open transaction</button>
                  </div>
                </div>
                <div className="mono" style={{whiteSpace: 'nowrap'}}>+{fmtMoney(x.amt)}</div>
              </div>
            ))}
            {otherActive.length > 0 && <div className="tiny" style={{marginTop: 4}}>Also active at this address: {otherActive.map(o => o.name).join(', ')}. If they moved out, mark them moved out so payments match automatically.</div>}
          </div>
        )}
        {paid > linkedPaid + 0.005 && (
          <div style={item}>
            <div><div>Recorded by hand</div><div className="tiny dim">{row && row.paidOn ? 'Marked paid ' + rgShortDate(row.paidOn) : 'No bank transaction linked'}</div></div>
            <div className="mono" style={{color: 'var(--sage)'}}>+{fmtMoney(paid - linkedPaid)}</div>
          </div>
        )}
      </div>

      <div style={sec}>
        <div className="up dim" style={{fontSize: 11, marginBottom: 2}}>Expenses this month · this property</div>
        <RgRecurring p={p} ym={ym} exp={exp} rowStyle={item}/>
        {exp.lines.map(x => (
          <div key={x.id} style={item}>
            <div style={{minWidth: 0}}>
              <div>{x.category || 'Expense'}</div>
              <div className="tiny dim" style={{overflowWrap: 'anywhere'}}>{rgShortDate(x.date)} · {x.desc || x.payee || ''}</div>
              {x.moved && <div className="tiny" style={{color: 'var(--blue)'}}>Paid in {rgMonthName(x.bankYm)}, counted here</div>}
              <RgSplitNote tx={(Store.state.transactions || []).find(t => t.id === x.txId)} slice={x.slice}/>
              <div className="row gap-12">
                <button onClick={() => rgOpenTransactions([x.txId], (x.category || 'Expense') + ' ' + rgShortDate(x.date) + ' · ' + ((p && p.address) || ''))} style={{background: 'none', border: 'none', padding: 0, marginTop: 3, color: 'var(--blue)', font: 'inherit', fontSize: 11, cursor: 'pointer'}}>Open transaction</button>
                <button onClick={() => onApply({ txId: x.txId, slice: x.slice, total: x.total, date: x.date, desc: x.desc || x.payee || '' })} style={{background: 'none', border: 'none', padding: 0, marginTop: 3, color: 'var(--blue)', font: 'inherit', fontSize: 11, cursor: 'pointer'}}>Move or split across months</button>
              </div>
            </div>
            <div className="mono" style={{whiteSpace: 'nowrap', color: 'var(--brick)'}}>{fmtMoney(-x.amount)}</div>
          </div>
        ))}
        {exp.lines.length === 0 && <div className="small dim" style={{padding: '6px 0'}}>No other expenses this month.</div>}
        <div style={{...line, borderTop: '1px solid var(--rule-soft)', marginTop: 4, paddingTop: 8}}><span>Total expenses</span><span className="mono" style={{color: 'var(--brick)'}}>{fmtMoney(exp.total)}</span></div>
        <div style={line}><b>Net for the month</b><span className="mono" style={{fontWeight: 700, color: net < 0 ? 'var(--brick)' : 'var(--sage)'}}>{fmtMoney(net)}</span></div>
      </div>

      <div style={{...sec, display: 'flex', gap: 8, flexWrap: 'wrap'}}>
        {row && owed > 0 && status[1] !== 'blue' && <Btn sz="sm" kind="primary" onClick={() => onMarkPaid && onMarkPaid(row)}>Mark paid</Btn>}
        {row && owed > 0 && status[1] === 'brick' && <Btn sz="sm" kind="danger" onClick={() => onNotice && onNotice(row)}>Send notice</Btn>}
        <Btn sz="sm" kind="ghost" onClick={() => rgOpenTransactions(p ? rgPropertyTxIds(p, ym) : allTxIds, (p ? p.address : tenant.name) + ' · ' + rgMonthName(ym))}>View in Transactions →</Btn>
        {p && <Btn sz="sm" kind="ghost" onClick={() => nav('/property/' + p.id + '/tenancy')}>Open property</Btn>}
      </div>
    </div>
  );
}

// ────── D: Not rented yet ──────
// Rental properties with no active tenant: how long each has sat empty, the rent it
// last brought in, the rent missed since, and what it costs to carry this month.
function rgVacantRentals() {
  const s = Store.state;
  const today = TODAY();
  const curYm = today.slice(0, 7);
  const activeProps = new Set((s.tenants || []).filter(t => t.status === 'active').map(t => t.propertyId));
  return (s.properties || []).filter(p => {
    if (['I', 'J'].includes(p.statusCode)) return false;
    if (activeProps.has(p.id)) return false;
    const ty = String(p.type || '').toLowerCase();
    return ty === 'rental' || ty === '1031' || ty === '1031 replacement' || p.statusCode === 'K' || p.statusCode === 'D';
  }).map(p => {
    const past = (s.tenants || []).filter(t => t.propertyId === p.id);
    const lastOut = past.map(t => t.moveOut).filter(Boolean).sort().pop() || null;
    const lastTenant = past.slice().sort((a, b) => String(a.moveOut || a.moveIn || '').localeCompare(String(b.moveOut || b.moveIn || ''))).pop() || null;
    const stageAt = (p.stageHistory && p.stageHistory.length) ? String(p.stageHistory[p.stageHistory.length - 1].at || '').slice(0, 10) : null;
    const since = lastOut || stageAt || p.purchaseDate || null;
    const days = since ? Math.max(0, daysBetween(since, today)) : null;
    const lastRent = lastTenant ? (lastTenant.rent || 0) : 0;
    const ready = p.statusCode === 'D' || p.statusCode === 'K';
    let pnl = null; try { pnl = typeof pnlPropertyYear === 'function' ? pnlPropertyYear(p, parseInt(curYm.slice(0, 4), 10)) : null; } catch (e) {}
    const exp = rgExpenses(p, curYm, pnl);
    return {
      p, since, days, lastRent, ready, exp,
      missed: ready && lastRent && days ? Math.round(lastRent * days / 30) : 0,
      group: ready ? 'ready' : (['A', 'B', 'C'].includes(p.statusCode) ? 'rehab' : 'other'),
    };
  }).sort((a, b) => (b.days || 0) - (a.days || 0));
}

function VacantRentalsView() {
  const store = useStore();
  const curYm = TODAY().slice(0, 7);
  const [filter, setFilter] = useState('all');
  const [selId, setSelId] = useState(null);
  const all = rgVacantRentals();
  const list = filter === 'all' ? all : all.filter(v => v.group === filter);
  const sel = all.find(v => v.p.id === selId) || null;
  const cnt = k => all.filter(v => v.group === k).length;
  const tot = {
    missed: all.reduce((a, v) => a + v.missed, 0),
    cost: all.reduce((a, v) => a + v.exp.total, 0),
    rent: all.reduce((a, v) => a + v.lastRent, 0),
  };
  const td = { padding: '12px 8px', borderTop: '1px solid var(--rule-soft)', fontSize: 13, textAlign: 'left' };
  const num = { ...td, textAlign: 'right', fontFamily: 'IBM Plex Mono, monospace', paddingRight: 14 };
  const toneFor = v => v.group === 'ready' ? 'sage' : v.group === 'rehab' ? 'ochre' : 'blue';
  const sec = { padding: '12px 14px', borderTop: '1px solid var(--rule-soft)' };
  const line = { display: 'flex', justifyContent: 'space-between', gap: 10, padding: '4px 0' };

  return (
    <div style={{display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 330px', gap: 16, alignItems: 'start'}} className="rg-wrap">
      <style>{RG_STYLE}</style>
      <Card>
        <CardHead title="Rentals without a tenant" right={
          <Segmented value={filter} onChange={setFilter} options={[
            { value: 'all', label: `All (${all.length})` },
            { value: 'ready', label: `Ready to rent (${cnt('ready')})` },
            { value: 'rehab', label: `In rehab (${cnt('rehab')})` },
            { value: 'other', label: `Other (${cnt('other')})` },
          ]}/>
        }/>
        <div className="row" style={{padding: '4px 0', borderBottom: '1px solid var(--rule)'}}>
          <div className="stat grow"><div className="stat__label">Empty rentals</div><div className="stat__value">{all.length}</div></div>
          <div className="stat stat--brick grow"><div className="stat__label">Rent missed so far</div><div className="stat__value">{fmtMoney(tot.missed)}</div><div className="stat__sub">ready-to-rent homes, at their last rent</div></div>
          <div className="stat grow"><div className="stat__label">Costs · {RG_MON_LONG[parseInt(curYm.slice(5), 10) - 1]}</div><div className="stat__value">{fmtMoney(tot.cost)}</div><div className="stat__sub">carrying them empty</div></div>
          <div className="stat grow"><div className="stat__label">Rent once leased</div><div className="stat__value" style={{color: 'var(--sage)'}}>{fmtMoney(tot.rent)}</div><div className="stat__sub">per month, at last rent</div></div>
        </div>
        <div style={{overflowX: 'auto'}}>
          <table style={{borderCollapse: 'separate', borderSpacing: 0, width: '100%', minWidth: 760}}>
            <thead>
              <tr>
                <th className="up dim" style={{padding: '10px 8px 10px 14px', textAlign: 'left'}}>Property</th>
                <th className="up dim" style={{padding: '10px 8px', textAlign: 'left'}}>Status</th>
                <th className="up dim" style={{padding: '10px 14px 10px 8px', textAlign: 'right'}}>Empty for</th>
                <th className="up dim" style={{padding: '10px 14px 10px 8px', textAlign: 'right'}}>Last rent</th>
                <th className="up dim" style={{padding: '10px 14px 10px 8px', textAlign: 'right'}}>Rent missed</th>
                <th className="up dim" style={{padding: '10px 14px 10px 8px', textAlign: 'right'}}>Costs this month</th>
              </tr>
            </thead>
            <tbody>
              {list.length === 0 && <tr><td colSpan={6}><Empty icon="✓" title="Every rental has a tenant" sub="Nothing in this group is sitting empty."/></td></tr>}
              {list.map(v => (
                <tr key={v.p.id} onClick={() => setSelId(v.p.id)} style={{cursor: 'pointer', background: selId === v.p.id ? 'var(--blue-tint)' : undefined}}>
                  <td style={{...td, paddingLeft: 14}}><div style={{fontWeight: 500}}>{v.p.address}</div><div className="addr-sub">{v.p.city || ''}</div></td>
                  <td style={td}><Tag tone={toneFor(v)}>{STATUS_LABEL[v.p.statusCode] || v.p.statusCode || '—'}</Tag></td>
                  <td style={num}>{v.days != null ? v.days + ' days' : '—'}</td>
                  <td style={num}>{v.lastRent ? fmtMoney(v.lastRent) : '—'}</td>
                  <td style={{...num, color: v.missed ? 'var(--brick)' : 'var(--ink-3)'}}>{v.missed ? fmtMoney(v.missed) : '—'}</td>
                  <td style={num}>{fmtMoney(v.exp.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card style={{position: 'sticky', top: 12}}>
        {!sel ? (
          <div className="card__body"><Empty icon="⌂" title="Pick a property" sub="Click a row to see how long it has been empty and what it costs this month."/></div>
        ) : (
          <div>
            <div className="card__head" style={{display: 'block'}}>
              <div className="up dim" style={{fontSize: 11}}>Not rented yet</div>
              <h3 style={{margin: '2px 0 0'}}>{sel.p.address}</h3>
              <div className="addr-sub">{sel.p.city || ''}</div>
            </div>
            <div style={{...sec, borderTop: 0}}>
              <Tag tone={toneFor(sel)}>{STATUS_LABEL[sel.p.statusCode] || sel.p.statusCode}</Tag>
              <div style={{...line, marginTop: 10}}><span>Empty since</span><span>{sel.since ? fmtDate(sel.since) + ' · ' + sel.days + ' days' : '—'}</span></div>
              <div style={line}><span>Last rent</span><span className="mono">{sel.lastRent ? fmtMoney(sel.lastRent) + '/mo' : '—'}</span></div>
              <div style={{...line, borderTop: '1px solid var(--rule-soft)', marginTop: 4, paddingTop: 8, alignItems: 'baseline'}}>
                <b>Rent missed so far</b>
                <span className="mono" style={{fontSize: 24, fontWeight: 500, color: sel.missed ? 'var(--brick)' : 'var(--ink-3)'}}>{sel.missed ? fmtMoney(sel.missed) : '—'}</span>
              </div>
              {!sel.ready && <div className="tiny dim">Rent missed only counts once a home is ready to rent.</div>}
            </div>
            <div style={sec}>
              <div className="up dim" style={{fontSize: 11, marginBottom: 2}}>Expenses · {rgMonthName(curYm)}</div>
              <RgRecurring p={sel.p} ym={curYm} exp={sel.exp} rowStyle={{...line, fontSize: 13}}/>
              {sel.exp.lines.map(x => (
                <div key={x.id} style={{...line, fontSize: 13}}><span style={{minWidth: 0}}>{x.category}<div className="tiny dim">{rgShortDate(x.date)} · {x.desc || x.payee || ''}</div><RgSplitNote tx={(Store.state.transactions || []).find(t => t.id === x.txId)} slice={x.slice}/><button onClick={() => rgOpenTransactions([x.txId], (x.category || 'Expense') + ' ' + rgShortDate(x.date) + ' · ' + sel.p.address)} style={{background: 'none', border: 'none', padding: 0, marginTop: 3, color: 'var(--blue)', font: 'inherit', fontSize: 11, cursor: 'pointer'}}>Open transaction</button></span><span className="mono" style={{color: 'var(--brick)', whiteSpace: 'nowrap'}}>{fmtMoney(-x.amount)}</span></div>
              ))}
              {sel.exp.lines.length === 0 && <div className="small dim" style={{padding: '6px 0'}}>No other expenses this month.</div>}
              <div style={{...line, borderTop: '1px solid var(--rule-soft)', marginTop: 4, paddingTop: 8}}><b>Cost of sitting empty</b><span className="mono" style={{fontWeight: 700, color: 'var(--brick)'}}>{fmtMoney(sel.exp.total)}</span></div>
            </div>
            <div style={{...sec, display: 'flex', gap: 8, flexWrap: 'wrap'}}>
              <Btn sz="sm" kind="primary" onClick={() => nav('/property/' + sel.p.id + '/tenancy')}>Add tenant</Btn>
              <Btn sz="sm" kind="ghost" onClick={() => nav('/property/' + sel.p.id)}>Open property</Btn>
              <Btn sz="sm" kind="ghost" onClick={() => rgOpenTransactions(rgPropertyTxIds(sel.p, curYm), sel.p.address + ' · ' + rgMonthName(curYm))}>View in Transactions →</Btn>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}

// ────── Mark Paid Modal ──────
function MarkPaidModal({ ledgerEntry, onClose }) {
  const t = getTenant(ledgerEntry.tenantId);
  const p = getProperty(ledgerEntry.propertyId);
  const lateFee = lateFeeFor(ledgerEntry);
  const totalOutstanding = ledgerEntry.charge - ledgerEntry.paid + lateFee;
  const [amount, setAmount] = useState(totalOutstanding);
  const [waive, setWaive] = useState(!!ledgerEntry.lateFeeWaived);
  const [acceptLower, setAcceptLower] = useState(false);
  const [showReconcile, setShowReconcile] = useState(true);

  // Recompute when the waive toggle CHANGES. This used to also run on mount and
  // add a flat 5% of rent as a late fee regardless of whether one was actually
  // owed — so opening the dialog on a tenant who merely has rent due pre-filled
  // rent + fee (e.g. $2,048 against a $1,950 charge) while the summary directly
  // above it read "Outstanding $1,950". Confirming recorded a phantom overpayment.
  const waiveTouched = React.useRef(false);
  React.useEffect(() => {
    if (!waiveTouched.current) { waiveTouched.current = true; return; }  // initial state is already right
    if (ledgerEntry.status === 'paid') return;
    // Ask the real fee rule (grace period, per-tenant policy, status) instead of guessing.
    const lf = waive ? 0 : lateFeeFor({ ...ledgerEntry, lateFeeWaived: false });
    setAmount((ledgerEntry.charge - ledgerEntry.paid) + lf);
  }, [waive]);

  function pickTx(tx) {
    if (waive !== !!ledgerEntry.lateFeeWaived) waiveLateFee(ledgerEntry.id, waive);
    markPaid(ledgerEntry.id, ledgerEntry.paid + tx.amount);
    linkLedgerToTransaction(ledgerEntry.id, tx.id);
    onClose();
  }

  return (
    <Modal title="Record payment" onClose={onClose}>
      <div className="col gap-14">
        <div>
          <div className="up dim">Tenant</div>
          <div className="serif" style={{fontSize: 18, fontWeight: 500}}>{t?.name}</div>
          <div className="addr-sub">{p?.address} · {ledgerEntry.source}</div>
        </div>

        {showReconcile && <ReconcilePicker ledger={ledgerEntry} onPick={pickTx} onSkip={() => setShowReconcile(false)}/>}

        <div className="row gap-16">
          <div>
            <div className="up dim">Charge</div>
            <div className="serif" style={{fontSize: 22, fontWeight: 500}}>{fmtMoney(ledgerEntry.charge)}</div>
          </div>
          <div className="divider-v"/>
          <div>
            <div className="up dim">Already paid</div>
            <div className="serif" style={{fontSize: 22, fontWeight: 500}}>{fmtMoney(ledgerEntry.paid)}</div>
          </div>
          {lateFee > 0 && !waive && (
            <>
              <div className="divider-v"/>
              <div>
                <div className="up dim">Late fee</div>
                <div className="serif" style={{fontSize: 22, fontWeight: 500, color: 'var(--ochre)'}}>{fmtMoney(lateFee)}</div>
              </div>
            </>
          )}
          <div className="divider-v"/>
          <div>
            <div className="up dim">Outstanding</div>
            <div className="serif" style={{fontSize: 22, fontWeight: 500, color: 'var(--brick)'}}>{fmtMoney(totalOutstanding)}</div>
          </div>
        </div>

        {(lateFee > 0 || ledgerEntry.lateFeeWaived) && (
          <label className="row gap-6 items-center small" style={{cursor: 'pointer'}}>
            <input type="checkbox" checked={waive} onChange={e => setWaive(e.target.checked)}/>
            <span>Waive late fee {waive && <span className="dim">(applies to this month only)</span>}</span>
          </label>
        )}

        <div>
          <div className="up dim" style={{marginBottom: 4}}>Amount received</div>
          <div className="row gap-8 items-center">
            <span className="serif" style={{fontSize: 22, color: 'var(--ink-3)'}}>$</span>
            <input className="input" style={{fontSize: 18, fontFamily: 'IBM Plex Mono, monospace', width: 160}}
              type="number" step="0.01"
              value={amount} onChange={e => setAmount(parseFloat(e.target.value)||0)} autoFocus/>
            {/* "fill outstanding" used to skip the late fee, so it disagreed with the
                Outstanding figure shown right above it. It now matches; "rent only"
                is the explicit way to take the rent and leave the fee. */}
            <Btn sz="sm" kind="ghost" onClick={() => setAmount((ledgerEntry.charge - ledgerEntry.paid) + (waive ? 0 : lateFeeFor({ ...ledgerEntry, lateFeeWaived: false })))}>fill outstanding</Btn>
            <Btn sz="sm" kind="ghost" onClick={() => setAmount(ledgerEntry.charge - ledgerEntry.paid)}>rent only</Btn>
          </div>
        </div>

        {(ledgerEntry.paid + amount) < ledgerEntry.charge && amount >= 0 && (
          <label className="row gap-6 items-center small" style={{cursor: 'pointer'}}>
            <input type="checkbox" checked={acceptLower} onChange={e => setAcceptLower(e.target.checked)}/>
            <span>Accept as paid in full at this lower rate <span className="dim">(reduces this month's charge to {fmtMoney(ledgerEntry.paid + amount)})</span></span>
          </label>
        )}

        <div className="row gap-12 items-center" style={{marginTop: 8}}>
          <span className="small dim">Recording as paid on {fmtDate(TODAY(), {full: true})}</span>
          <div className="grow"></div>
          <Btn kind="ghost" onClick={onClose}>Cancel</Btn>
          <Btn kind="primary" onClick={() => {
            if (waive !== !!ledgerEntry.lateFeeWaived) waiveLateFee(ledgerEntry.id, waive);
            if (acceptLower && (ledgerEntry.paid + amount) < ledgerEntry.charge) {
              settleReducedRent(ledgerEntry.id, ledgerEntry.paid + amount);
            } else {
              markPaid(ledgerEntry.id, ledgerEntry.paid + amount);
            }
            onClose();
          }}>Record payment</Btn>
        </div>
      </div>
    </Modal>
  );
}

// ────── Notice modal (live preview before generating) ──────
function NoticeModal({ ledgerEntry, onClose }) {
  const t = getTenant(ledgerEntry.tenantId);
  const p = getProperty(ledgerEntry.propertyId);
  const lateFee = lateFeeFor(ledgerEntry);
  const totalDue = ledgerEntry.charge - ledgerEntry.paid + lateFee;
  return (
    <Modal title="10-day notice to pay or quit"
      onClose={onClose}
      right={<Btn sz="sm" kind="primary" onClick={() => openPrintWindow([ledgerEntry])}>🖨 Print / save PDF</Btn>}>
      <div style={{background: 'white', border: '1px solid var(--rule)', padding: '36px 44px', borderRadius: 6, color: '#1c1a14', fontFamily: 'IBM Plex Sans'}}>
        <div className="row between items-start mb-16">
          <AtmoreLogo size={36}/>
          <div className="small" style={{textAlign:'right', color:'#4a463c'}}>
            Atmore Properties, LLC<br/>
            P.O. Box 12345 · Charlotte, NC 28202<br/>
            704-555-0100
          </div>
        </div>
        <div style={{borderTop: '2px solid #1c1a14', marginBottom: 18}}/>
        <div className="text-c mb-16">
          <div className="serif" style={{fontSize: 20, fontWeight: 600, letterSpacing: '0.04em'}}>10-DAY NOTICE TO PAY RENT OR QUIT</div>
          <div className="small dim" style={{marginTop: 4}}>(In compliance with N.C. Gen. Stat. § 42-3)</div>
        </div>
        <div className="small" style={{lineHeight: 1.7}}>
          <p><strong>To:</strong> {t?.name || '—'}<br/>
          <strong>Premises:</strong> {p?.address}, {p?.city} {p?.state} {p?.zip}<br/>
          <strong>Date:</strong> {fmtDate(TODAY(), {full: true})}</p>

          <p>You are hereby notified that you are in default on the payment of rent for the above-described premises. The total amount currently due and owing is:</p>

          <table style={{width: '100%', fontSize: 13, marginTop: 8, marginBottom: 8, borderCollapse: 'collapse'}}>
            <tbody>
              <tr><td style={{padding: '4px 0', borderBottom: '1px dotted #c9c2b5'}}>Rent for {fmtMonthLong(ledgerEntry.month)}</td><td className="text-r mono">{fmtMoney(ledgerEntry.charge)}</td></tr>
              {ledgerEntry.paid > 0 && <tr><td style={{padding: '4px 0', borderBottom: '1px dotted #c9c2b5'}}>Less amount already paid</td><td className="text-r mono" style={{color: 'var(--sage)'}}>−{fmtMoney(ledgerEntry.paid)}</td></tr>}
              <tr><td style={{padding: '4px 0', borderBottom: '1px dotted #c9c2b5'}}>Late fee (per lease)</td><td className="text-r mono">{fmtMoney(lateFee)}</td></tr>
              <tr><td style={{padding: '4px 0', fontWeight: 600, borderTop: '1px solid #1c1a14'}}>Total due</td><td className="text-r mono" style={{fontWeight: 600}}>{fmtMoney(totalDue)}</td></tr>
            </tbody>
          </table>

          <p>You are required to pay the above amount in full <strong>within ten (10) days</strong> of receipt of this notice, or to surrender possession of the premises. If you fail to do either, legal proceedings for possession of the premises will be instituted against you.</p>

          <p>Payment may be made via the methods previously used (Zelle, certified check) at the address above. This notice does not waive landlord's right to collect any additional rent, fees, or damages that accrue.</p>

          <div className="row between" style={{marginTop: 24, gap: 24}}>
            <div className="grow"><div style={{borderBottom: '1px solid #1c1a14'}}>&nbsp;</div><div className="tiny dim mt-4">Landlord / authorized agent</div></div>
            <div className="grow"><div style={{borderBottom: '1px solid #1c1a14'}}>&nbsp;</div><div className="tiny dim mt-4">Date</div></div>
          </div>
        </div>
      </div>
    </Modal>
  );
}

window.RentRollScreen = RentRollScreen;
