// Runs apps-script/Code.gs and Style.gs in Node against a fake Sheet and a fake Stripe (nothing real is read or
// written): the subscription sync, the dry run, the move of the Sales box, the welcome emails, and the sign-up fixes.
//   node test/code_gs_test.js
const fs = require('fs'), path = require('path'), vm = require('vm');
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const SRC = ['Code.gs', 'Style.gs'].map(f => fs.readFileSync(path.join(__dirname, '..', 'apps-script', f), 'utf8')).join('\n');

// ---------- a fake spreadsheet: values only, formatting calls are no-ops ----------
const colNum = s => s.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
const isDate = v => Object.prototype.toString.call(v) === '[object Date]';   // Code.gs runs in its own realm: its Dates are not this file's Date
// anything the fake does not model (formatting, widths, banding) is a no-op that returns itself
const loose = o => { const P = new Proxy(o, {get: (t, k) => k in t ? t[k] : k === 'then' || typeof k === 'symbol' ? undefined : () => P}); return P; };
class Sheet {
  constructor(name) { this.name = name; this.cells = new Map(); this.maxRows = 1000; }
  get(r, c) { const v = this.cells.get(r + ',' + c); return v === undefined ? '' : v; }
  set(r, c, v) { if (v === '' || v == null) this.cells.delete(r + ',' + c); else this.cells.set(r + ',' + c, v); }
  getRange(a, b, nr, nc) {
    if (typeof a === 'string') {
      const m = a.match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/); const c1 = colNum(m[1]), r1 = +m[2], c2 = m[3] ? colNum(m[3]) : c1, r2 = m[4] ? +m[4] : r1;
      return range(this, r1, c1, r2 - r1 + 1, c2 - c1 + 1);
    }
    return range(this, a, b, nr || 1, nc || 1);
  }
  getMaxRows() { return this.maxRows; } getMaxColumns() { return 26; }
  getLastRow() { let m = 0; for (const k of this.cells.keys()) m = Math.max(m, +k.split(',')[0]); return m; }
  appendRow(a) { const r = this.getLastRow() + 1; a.forEach((v, i) => this.set(r, i + 1, v)); }
  insertRowsAfter(at, n) { this.maxRows += n; }
  getBandings() { return []; }
  setFrozenRows() {}
  row(r, n) { return Array.from({length: n || 15}, (_, i) => this.get(r, i + 1)); }
  rowsWhere(col, test) { const out = []; for (let r = 2; r <= this.getLastRow(); r++) if (test(this.get(r, col))) out.push(r); return out; }
}
function range(sh, r, c, nr, nc) {
  const R = {
    getValues: () => Array.from({length: nr}, (_, i) => Array.from({length: nc}, (_, j) => sh.get(r + i, c + j))),
    getDisplayValues: () => R.getValues().map(row => row.map(v => isDate(v) ? v.toISOString().slice(0, 10) : String(v))),
    getFormulas: () => R.getValues().map(row => row.map(v => typeof v === 'string' && v[0] === '=' ? v : '')),
    getValue: () => sh.get(r, c),
    setValue: v => { sh.set(r, c, v); return P; },
    setValues: vals => { if (vals.length !== nr || vals.some(x => x.length !== nc)) throw new Error(`setValues: ${vals.length}x${vals[0].length} into ${nr}x${nc}`); vals.forEach((row, i) => row.forEach((v, j) => sh.set(r + i, c + j, v))); return P; },
    setFormula: f => { sh.set(r, c, f); return P; },
    clear: () => { for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) sh.set(r + i, c + j, ''); return P; },
    getNextDataCell: () => { for (let x = r - 1; x >= 1; x--) if (sh.get(x, c) !== '') return range(sh, x, c, 1, 1); return range(sh, 1, c, 1, 1); },
    getRow: () => r, getColumn: () => c
  };
  const P = loose(R);   // formatting: chainable no-ops
  return P;
}
function world(opts) {
  opts = opts || {};
  const sheets = {}, props = Object.assign({}, opts.props), mails = [], logs = [], calls = [], cache = new Map(), propWrites = [];
  const ss = loose({getSheetByName: n => sheets[n] || null, insertSheet: n => (sheets[n] = loose(new Sheet(n))), getSheets: () => Object.values(sheets), deleteSheet() {}});
  const stripe = opts.stripe;
  const ctx = {
    SpreadsheetApp: {getActiveSpreadsheet: () => ss, Direction: {UP: 'up'}, BandingTheme: {LIGHT_GREY: 1}, WrapStrategy: {CLIP: 1}, BorderStyle: {SOLID_MEDIUM: 1}},
    PropertiesService: {getScriptProperties: () => ({getProperty: k => props[k] == null ? null : props[k], setProperty: (k, v) => { propWrites.push(k); props[k] = v; }})},
    CacheService: {getScriptCache: () => ({get: k => cache.get(k) || null, put: (k, v) => cache.set(k, v)})},
    LockService: {getScriptLock: () => ({tryLock: () => true, releaseLock() {}})},
    Utilities: {formatDate: (d, tz, f) => d.toISOString().slice(0, /HH/.test(f) ? 16 : 10).replace('T', ' '), base64EncodeWebSafe: s => Buffer.from(String(s)).toString('base64url')},
    MailApp: {sendEmail: (a, b, c) => mails.push(typeof a === 'object' ? a : {to: a, subject: b, body: c})},
    Session: {getEffectiveUser: () => ({getEmail: () => 'owner@example.com'})},
    Logger: {log: s => logs.push(String(s))},
    ContentService: {createTextOutput: s => ({setMimeType: () => JSON.parse(s)}), MimeType: {JSON: 'json'}},
    ScriptApp: {getProjectTriggers: () => [], newTrigger: () => ({timeBased: () => ({everyMinutes: () => ({create() {}})})})},
    UrlFetchApp: {fetch: (url, o) => { calls.push(url.replace('https://api.stripe.com/v1/', '')); if ((o || {}).method && o.method !== 'get') throw new Error('non-GET call to Stripe: ' + url); return stripe(url); }}
  };
  vm.createContext(ctx); vm.runInContext(SRC, ctx);
  const date = vm.runInContext('(function (ms) { return new Date(ms); })', ctx);   // a Date from Code.gs's realm, as Sheets would hand back
  return {ctx, sheets, props, mails, logs, calls, propWrites, ss, date};
}

// ---------- a fake Stripe ----------
const NOW = Math.floor(Date.UTC(2026, 10, 29, 18) / 1000), DAY = 86400;
const T = {kitOld: NOW - 20 * DAY, legacy: NOW - 15 * DAY, pdStart: NOW - 40 * DAY, s5: NOW - 2 * DAY, s15: NOW - DAY, kitNew: NOW - 3600, dash: NOW - 1800};
const sess = (id, o) => Object.assign({id, object: 'checkout.session', status: 'complete', payment_status: 'paid', currency: 'usd', payment_link: null, customer: null, customer_details: {}}, o);
const SESSIONS = [
  sess('cs_kit_old', {mode: 'payment', amount_total: 5000, created: T.kitOld, customer_details: {name: 'Kit Person', email: 'kit@example.com'}}),
  sess('cs_legacy', {mode: 'subscription', subscription: 'sub_legacy', amount_total: 500, amount_subtotal: 500, created: T.legacy, payment_link: 'plink_5', customer_details: {name: 'Leo Old', email: 'leo@example.com'}}),
  sess('cs_pd', {mode: 'subscription', subscription: 'sub_pd', amount_total: 500, amount_subtotal: 500, created: T.pdStart, payment_link: 'plink_5', customer: 'cus_pd', customer_details: {name: 'Cara Late', email: 'cara@example.com'}}),
  sess('cs_sub5', {mode: 'subscription', subscription: 'sub_5', amount_total: 535, amount_subtotal: 500, created: T.s5, payment_link: 'plink_5', customer: 'cus_5', customer_details: {name: 'Ann Buyer', email: 'Ann@Example.com', phone: '+13125550100'}}),
  sess('cs_sub15', {mode: 'subscription', subscription: 'sub_15', amount_total: 1500, amount_subtotal: 1500, created: T.s15, payment_link: 'plink_15', customer: 'cus_15', customer_details: {name: 'Ben Buyer', email: 'ben@example.com'}}),
  sess('cs_kit_new', {mode: 'payment', amount_total: 24900, created: T.kitNew, customer_details: {name: '=HYPERLINK("x")', email: '+trick@example.com'}}),
  sess('cs_unpaid', {mode: 'payment', payment_status: 'unpaid', amount_total: 5000, created: T.kitNew})
];
const item = (cents, o) => ({data: [Object.assign({price: {unit_amount: cents, currency: 'usd', recurring: {interval: 'month'}}, quantity: 1}, o || {})]});
function subsData() {
  return [
    {id: 'sub_legacy', status: 'active', customer: 'cus_leo', currency: 'usd', start_date: T.legacy, current_period_end: NOW + 15 * DAY, cancel_at_period_end: false, cancel_at: null, items: item(500)},
    {id: 'sub_5', status: 'active', customer: 'cus_5', currency: 'usd', start_date: T.s5, cancel_at_period_end: false, cancel_at: null, items: item(500, {current_period_end: T.s5 + 30 * DAY})},   // newer API: period end on the item
    {id: 'sub_15', status: 'canceled', customer: 'cus_15', currency: 'usd', start_date: T.s15, ended_at: NOW - 600, canceled_at: NOW - 600, current_period_end: T.s15 + 30 * DAY, cancel_at_period_end: false, items: item(1500)},
    {id: 'sub_pd', status: 'past_due', customer: 'cus_pd', currency: 'usd', start_date: T.pdStart, current_period_end: NOW + 20 * DAY, cancel_at_period_end: true, cancel_at: null, items: item(500)},
    {id: 'sub_inc', status: 'incomplete', customer: 'cus_inc', currency: 'usd', start_date: NOW - 100, current_period_end: NOW + 30 * DAY, items: item(500)},
    {id: 'sub_dash', status: 'active', customer: 'cus_dash', currency: 'usd', start_date: T.dash, current_period_end: T.dash + 30 * DAY, cancel_at_period_end: false, items: item(1500)}
  ];
}
function stripeFake(state) {
  const json = (code, body) => ({getResponseCode: () => code, getContentText: () => JSON.stringify(body)});
  const denied = what => json(403, {error: {type: 'invalid_request_error', message: `The provided key does not have the required permissions for this endpoint. Having the '${what}' permission would allow this request to continue.`}});
  return url => {
    const u = new URL(url), q = u.searchParams, p = u.pathname.replace('/v1/', '');
    if (p === 'checkout/sessions') {
      if (q.get('subscription')) return json(200, {data: SESSIONS.filter(s => s.subscription === q.get('subscription')).slice(0, 1), has_more: false});
      const gte = +(q.get('created[gte]') || 0);
      return json(200, {data: SESSIONS.filter(s => s.created >= gte).sort((a, b) => b.created - a.created), has_more: false});
    }
    if (p === 'subscriptions') return state.subs ? json(200, {data: state.subsData(), has_more: false}) : denied('rak_subscription_read');
    const cm = p.match(/^customers\/(.+)$/);
    if (cm) return state.customers ? json(200, {id: cm[1], name: 'Dana Dash', email: 'dana@example.com', phone: null}) : denied('rak_customer_read');
    return json(404, {error: {message: 'no route ' + p}});
  };
}
// a Paid tab the way the live Sheet looks today: A:L, one Kit sale, one $5 row from the older sync, the Sales box at M1:O11
function oldPaidTab(w) {
  const sh = w.ss.insertSheet('Paid');
  sh.appendRow(['paid_at', 'name', 'email', 'phone', 'amount', 'currency', 'stripe_session', 'payment_link', 'delivered', 'product', 'github', 'customer']);
  sh.appendRow([w.date(T.kitOld * 1000), 'Kit Person', 'kit@example.com', '', 50, 'USD', 'cs_kit_old', 'plink_kit', 'emailed 2026-11-09 10:00; no GitHub', 'Crawler Kit', '', 'cus_kit']);
  sh.appendRow([w.date(T.legacy * 1000), 'Leo Old', 'leo@example.com', '', 5, 'USD', 'cs_legacy', 'plink_5', 'welcome emailed 2026-11-14 10:00', 'Founding $5/mo', '', 'cus_leo']);
  const box = [['Sales', '', ''], ['Total revenue', '=SUM(E2:E)', ''], ['Number of sales', '=COUNTA(G2:G)', ''], ['Average sale', '=IFERROR(N2/N3,0)', ''], ['Deliveries that need you', '=COUNTIF(I2:I,"NEEDS YOU*")', ''], ['', '', ''],
    ['product', 'sales', 'revenue'], ['Crawler Kit', '=COUNTIF(J2:J,M8)', '=SUMIF(J2:J,M8,E2:E)'], ['Investor Edition', '=COUNTIF(J2:J,M9)', '=SUMIF(J2:J,M9,E2:E)'], ['Founding $5/mo', '=COUNTIF(J2:J,M10)', '=SUMIF(J2:J,M10,E2:E)'], ['Other / blank', '=N3-N8-N9-N10', '=N2-O8-O9-O10']];
  sh.getRange('M1:O11').setValues(box);
  const wl = w.ss.insertSheet('Waitlist');
  wl.appendRow(['first_seen', 'last_seen', 'phone', 'email', 'tier', 'source', 'sms_email_consent', 'consent_text', 'timezone', 'times_submitted', 'stocks']);
  wl.appendRow([w.date(Date.now()), w.date(Date.now()), '', 'ann@example.com', 'free', 'tiktok', 'yes', 'x', 'America/Chicago', 1, 'NVDA']);
  wl.appendRow([w.date(Date.now()), w.date(Date.now()), '', "'+trick@example.com", 'free', 'tiktok', 'yes', 'x', '', 1, '']);
  return sh;
}
const PROPS = {STRIPE_KEY: 'fake-read-only-key', PAID_SINCE: String(T.s5 - 100), DELIVER_SINCE: String(T.s5 - 50), MANAGE_LINK: 'https://billing.stripe.com/p/login/test_portal', TERMS_URL: 'https://example.test/terms.html'};
const snap = w => JSON.stringify(Object.values(w.sheets).map(s => [s.name, [...s.cells.entries()].map(([k, v]) => [k, isDate(v) ? v.toISOString() : v])])) + JSON.stringify(w.props);
const nRows = sh => sh.rowsWhere(1, v => v !== '').length;   // data rows (column A), not the box beside them
const byKey = (sh, key) => { const r = sh.rowsWhere(7, v => v === key); return r.length === 1 ? sh.row(r[0]) : r.length; };
const day = v => isDate(v) ? v.toISOString().slice(0, 10) : v;
const iso = t => new Date(t * 1000).toISOString().slice(0, 10);

// ======================= 1. dry run: says everything, writes nothing =======================
{
  const state = {subs: true, customers: true, subsData};
  const w = world({props: PROPS, stripe: stripeFake(state)}); const sh = oldPaidTab(w);
  const before = snap(w);
  const out = w.ctx.syncPaidDryRun();
  ok(snap(w) === before && !w.mails.length && !w.propWrites.length, 'dry run: no cell, property or email changed');
  ok(w.calls.every(c => /^(checkout\/sessions|subscriptions|customers\/)/.test(c)), 'dry run: only read calls to Stripe ' + JSON.stringify([...new Set(w.calls.map(c => c.split('?')[0]))]));
  ok(/would move the Sales box from M1:O11 to Q1/.test(out) && /Subscriptions read OK \(6\)/.test(out), 'dry run: reports the box move and the subscriptions it read');
  ok(/Would add 5 rows/.test(out) && /\$5\/mo \| \$5 USD \| active \| renews \d{4}-\d\d-\d\d \| cancels at period end: no \| a\*\*\*@e\*\*\*\.com \| A\. \| sub_5/.test(out), 'dry run: lists the new rows with plan, status and dates');
  ok(/row 3 stripe_session: cs_legacy -> sub_legacy/.test(out) && /row 3 product: Founding \$5\/mo -> \$5\/mo/.test(out) && /row 3 status: \(blank\) -> active/.test(out) &&
    /row 3 renews_or_ends: \(blank\) -> \d{4}-\d\d-\d\d$/m.test(out) && /row 3 cancels_at_period_end: \(blank\) -> no/.test(out) && /Would update 5 cells/.test(out), 'dry run: lists the 5 updates to the older $5 row, dates as dates');
  ok(/Would email a welcome to a\*\*\*@e\*\*\*\.com \(\$5\/mo\)/.test(out) && /Would email the Investor Edition download to \+\*\*\*@e\*\*\*\.com/.test(out) && !/welcome to c\*\*\*/.test(out), 'dry run: lists the emails (no welcome for past_due or canceled)');
  ok(/Would mark 2 Waitlist rows as paid/.test(out) && /PAID_SINCE: would go from/.test(out), 'dry run: Waitlist marks and PAID_SINCE');
  ok(!/ann@|ben@|cara@|dana@|kit@|leo@|trick@|Ann Buyer|Ben Buyer|Cara Late|Dana Dash/i.test(out), 'dry run: no full email or name in the log');
  ok(w.logs.join('\n') === out, 'dry run: the same text goes to Logger');
}

// ======================= 2. the real sync: one row per subscription, kept current =======================
{
  const state = {subs: true, customers: true, subsData};
  const w = world({props: PROPS, stripe: stripeFake(state)}); const sh = oldPaidTab(w);
  const out1 = w.ctx.syncPaid();
  ok(/Layout: Sales box moved from M1:O11\. Paid: box Q1:S14 written/.test(out1), 'sync: says the box moved ' + JSON.stringify(out1.split('\n')[0]));
  ok(sh.row(1).join() === 'paid_at,name,email,phone,amount,currency,stripe_session,payment_link,delivered,product,github,customer,status,renews_or_ends,cancels_at_period_end', 'sync: header A:O');
  ok(sh.get(1, 17) === 'Sales' && /COUNTIF\(M2:M,"active"\)/.test(sh.get(2, 18)), 'sync: the Sales box now sits at Q1 and counts active subscriptions');
  const OLD = ['Sales', 'Total revenue', 'Number of sales', 'Average sale', 'Deliveries that need you', 'product', 'sales', 'revenue', 'Crawler Kit', 'Investor Edition', 'Founding $5/mo', 'Other / blank'];
  ok(!sh.getRange('M2:O11').getValues().flat().some(v => OLD.includes(v) || /^=/.test(String(v))), 'sync: nothing of the old box is left in M:O');
  const kit = byKey(sh, 'cs_kit_old');
  ok(kit[9] === 'Crawler Kit' && kit[12] === '' && kit[13] === '' && kit[14] === '', 'sync: the old Kit row is untouched, no status');
  const leo = byKey(sh, 'sub_legacy');
  ok(Array.isArray(leo) && leo[9] === '$5/mo' && leo[12] === 'active' && day(leo[13]) === iso(NOW + 15 * DAY) && leo[14] === 'no' && /^welcome emailed/.test(leo[8]) && sh.rowsWhere(7, v => v === 'cs_legacy').length === 0, 'sync: the older $5 row (keyed by its checkout) becomes the sub_ row, no second row');
  const ann = byKey(sh, 'sub_5');
  ok(Array.isArray(ann) && ann[1] === 'Ann Buyer' && ann[2] === 'ann@example.com' && ann[4] === 5 && ann[9] === '$5/mo' && ann[12] === 'active' && day(ann[13]) === iso(T.s5 + 30 * DAY) && ann[14] === 'no' && ann[7] === 'plink_5' && day(ann[0]) === iso(T.s5), 'sync: $5 subscription row (period end read from the item, newer API)');
  const ben = byKey(sh, 'sub_15');
  ok(Array.isArray(ben) && ben[9] === '$15/mo' && ben[4] === 15 && ben[12] === 'canceled' && day(ben[13]) === iso(NOW - 600) && ben[14] === 'ended' && ben[8] === '', 'sync: canceled $15 row shows its end date, no welcome');
  const cara = byKey(sh, 'sub_pd');
  ok(Array.isArray(cara) && cara[2] === 'cara@example.com' && cara[12] === 'past_due' && cara[14] === 'yes' && day(cara[13]) === iso(NOW + 20 * DAY) && cara[8] === '', 'sync: past_due row that cancels at period end; name and email found by its subscription id');
  const dana = byKey(sh, 'sub_dash');
  ok(Array.isArray(dana) && dana[2] === 'dana@example.com' && dana[9] === '$15/mo', 'sync: a subscription with no checkout gets its email from the customer record');
  ok(byKey(sh, 'sub_inc') === 0, 'sync: an incomplete (never paid) subscription is not listed');
  const inv = byKey(sh, 'cs_kit_new');
  ok(Array.isArray(inv) && inv[9] === 'Investor Edition' && inv[1] === "'=HYPERLINK(\"x\")" && inv[2] === "'+trick@example.com" && /^NEEDS YOU: no INVESTOR_DOWNLOAD/.test(inv[8]), 'sync: a one-time sale still lands; a name or email starting with = or + stays text');
  ok(w.mails.some(m => m.to === 'owner@example.com' && m.subject === 'Crawler sale needs you: Investor Edition for +trick@example.com'), 'sync: the note to Brock shows the email as typed (no apostrophe)');
  ok(byKey(sh, 'cs_unpaid') === 0, 'sync: an unpaid checkout is not listed');
  const welcomes = w.mails.filter(m => /^Welcome to the Crawler/.test(m.subject));
  ok(welcomes.length === 2 && welcomes.some(m => m.to === 'ann@example.com' && /your \$5 a month plan/.test(m.subject)) && welcomes.some(m => m.to === 'dana@example.com' && /\$15 a month/.test(m.subject)), 'sync: welcome emails to the two new active subscribers ' + JSON.stringify(w.mails.map(m => m.to + ': ' + m.subject)));
  const a = welcomes.find(m => m.to === 'ann@example.com').body, d = welcomes.find(m => m.to === 'dana@example.com').body;
  ok(/\$5 a month, renews monthly until you cancel/.test(a) && /founding price: it stays \$5 a month/.test(a) && a.includes(PROPS.MANAGE_LINK) && a.includes(PROPS.TERMS_URL) && a.includes('https://crawlerapp.up.railway.app/app') && !/app opens soon/.test(a) && /Not investment advice/.test(a) && !/weekly email/i.test(a), 'sync: the $5 welcome has the price, renewal, founding price, cancel link, terms, app link, no weekly email');
  ok(/\$15 a month, renews monthly/.test(d) && !/founding/.test(d), 'sync: the $15 welcome has no founding line');
  ok(/^welcome emailed/.test(byKey(sh, 'sub_5')[8]) && /^welcome emailed/.test(byKey(sh, 'sub_dash')[8]), 'sync: welcomed rows say so in delivered');
  const wl = w.sheets.Waitlist;
  ok(wl.get(2, 5) === 'paid $5/mo' && wl.get(3, 5) === 'paid', 'sync: Waitlist rows marked "paid $5/mo" and "paid" (an apostrophe-guarded email still matches)');
  ok(+w.props.PAID_SINCE === T.dash - 3600 || +w.props.PAID_SINCE === T.kitNew - 3600, 'sync: PAID_SINCE moves forward ' + w.props.PAID_SINCE);
  ok(w.calls.every(c => /^(checkout\/sessions|subscriptions|customers\/)/.test(c)), 'sync: only read calls to Stripe');

  // again: nothing new
  const rows0 = nRows(sh), mails0 = w.mails.length, s0 = snap(w);
  ok(rows0 === 7, 'sync: 2 old rows + 5 new rows ' + rows0);
  w.ctx.syncPaid();
  ok(nRows(sh) === rows0 && w.mails.length === mails0, 'sync again: no new rows and no new emails');
  ok(snap(w).replace(/"PAID_SINCE":"\d+"/, '') === s0.replace(/"PAID_SINCE":"\d+"/, ''), 'sync again: no cell changed');

  // Ann cancels in the portal (at period end): her row updates in place
  state.subsData = () => subsData().map(s => s.id === 'sub_5' ? Object.assign(s, {cancel_at_period_end: true, cancel_at: T.s5 + 30 * DAY}) : s);
  w.ctx.syncPaid();
  const ann2 = byKey(sh, 'sub_5');
  ok(nRows(sh) === rows0 && ann2[12] === 'active' && ann2[14] === 'yes' && day(ann2[13]) === iso(T.s5 + 30 * DAY) && w.mails.length === mails0, 'sync after a cancel: same row now says cancels at period end, with the end date; no email');
  // the dry run reads the new layout too
  const out2 = w.ctx.syncPaidDryRun();
  ok(/Would add no rows/.test(out2) && /Would update no cells/.test(out2) && !/Layout/.test(out2), 'dry run on the new layout: nothing to add or update');
}

// ======================= 3. key without "Subscriptions: Read": nothing lost, a clear error =======================
{
  const state = {subs: false, customers: false, subsData};
  const w = world({props: PROPS, stripe: stripeFake(state)}); const sh = oldPaidTab(w);
  let err = '';
  try { w.ctx.syncPaid(); } catch (e) { err = String(e.message); }
  ok(/STRIPE_KEY needs "Subscriptions: Read"/.test(err) && /Everything else synced/.test(err), 'no Subscriptions permission: syncPaid ends with an error naming it ' + JSON.stringify(err));
  const a = byKey(sh, 'cs_sub5'), i = byKey(sh, 'cs_kit_new');
  ok(Array.isArray(a) && a[9] === '$5/mo' && a[4] === 5 && a[12] === '' && Array.isArray(i), 'no Subscriptions permission: the $5 checkout and the one-time sale still land (old way, no status)');
  ok(w.mails.some(m => m.to === 'ann@example.com' && /^Welcome/.test(m.subject)), 'no Subscriptions permission: the new subscriber is still welcomed');
  const out = w.ctx.syncPaidDryRun();
  ok(/Would end with an error: STRIPE_KEY needs "Subscriptions: Read"/.test(out), 'dry run names the missing permission');
  // permission added: the same rows become subscription rows, no duplicates, no second welcome
  state.subs = true; state.customers = true;
  const mails0 = w.mails.length;
  w.ctx.syncPaid();
  ok(byKey(sh, 'cs_sub5') === 0 && Array.isArray(byKey(sh, 'sub_5')) && byKey(sh, 'sub_5')[12] === 'active' && sh.rowsWhere(3, v => v === 'ann@example.com').length === 1, 'permission added: the checkout row turns into the subscription row, once');
  ok(w.mails.filter(m => m.to === 'ann@example.com').length === 1 && w.mails.slice(mails0).every(m => m.to !== 'ann@example.com' && m.to !== 'ben@example.com'), 'permission added: nobody is welcomed twice');
}

// ======================= 4. something unknown in M:O: left alone =======================
{
  const w = world({props: PROPS, stripe: stripeFake({subs: true, customers: true, subsData})}); const sh = oldPaidTab(w);
  sh.getRange('M1:O11').clear(); sh.set(1, 13, 'my notes');
  let err = ''; try { w.ctx.syncPaid(); } catch (e) { err = String(e.message); }
  const a = byKey(sh, 'cs_sub5');
  ok(sh.get(1, 13) === 'my notes' && /M1:O11 holds something other than the old Sales box/.test(err) && /move it, then run syncPaid/.test(err) && Array.isArray(byKey(sh, 'cs_kit_new')) && Array.isArray(a) && a[9] === '$5/mo' && sh.get(sh.rowsWhere(7, v => v === 'cs_sub5')[0], 13) === '',
    'M1:O11 holds something else: not touched, nobody who paid is missing (old way, nothing written to M:O), a clear error');
}

// ======================= 5. sign-ups (doPost): email through safe_, never a phone overwrite =======================
{
  const w = world({props: PROPS, stripe: () => { throw new Error('no Stripe here'); }});
  const post = o => w.ctx.doPost({parameter: Object.assign({consent: 'yes', consent_text: 'I agree (email)', tier: 'waitlist', source: 'tiktok'}, o)});
  const wl = () => w.sheets.Waitlist;
  ok(post({email: '+formula@example.com'}).ok === true && wl().get(2, 4) === "'+formula@example.com", 'sign-up: an email starting with + is saved as text');
  ok(wl().get(2, 5) === 'free' && wl().get(2, 3) === '', 'sign-up: the page\'s "waitlist" tier saves as free, no phone');
  // the same email again (after the 1-minute throttle) matches the same row, with the apostrophe
  w.ctx.CacheService.getScriptCache = () => ({get: () => null, put() {}});   // the 1-minute repeat limit, switched off for the repeats below
  post({email: '+FORMULA@example.com', phone: '+13125550188', consent_text: 'I agree (email) | Text me'});
  ok(wl().getLastRow() === 2 && wl().get(2, 3) === "'+13125550188" && wl().get(2, 10) === 2 && /Text me/.test(wl().get(2, 8)), 'sign-up again with a phone: same row, phone added (it had none), consent updated');
  post({email: '+formula@example.com', phone: '+16465550199', consent_text: 'I agree (email) | Text me at the other number'});
  ok(wl().getLastRow() === 2 && wl().get(2, 3) === "'+13125550188" && !/other number/.test(wl().get(2, 8)) && wl().get(2, 10) === 3, 'sign-up with someone\'s email and another phone: the phone and its consent stay');
  post({email: '+formula@example.com', consent_text: 'I agree (email only)'});
  ok(wl().get(2, 3) === "'+13125550188" && /Text me/.test(wl().get(2, 8)), 'sign-up with no phone: the phone and its texts consent stay');
  post({email: 'other@example.com', phone: '+13125550188'});
  ok(wl().getLastRow() === 3 && wl().get(2, 4) === "'+formula@example.com" && wl().get(3, 4) === 'other@example.com', 'the same phone with a different email: a new row; the first row\'s email is untouched');
  ok(post({email: 'bad', phone: ''}).ok === false && post({email: 'x@y.co', consent: 'no'}).ok === false && wl().getLastRow() === 3, 'bad email or no consent: rejected');
  ok(post({email: 'bot@example.com', company: 'spam'}).ok === true && wl().getLastRow() === 3, 'honeypot: dropped quietly');
}

// ======================= 5a. App sign-ups tab (appAccount_): every app account, one row each =======================
{
  const KEY = 'app-key-0123456789abcdef';
  const w = world({props: Object.assign({}, PROPS, {APP_SHEET_KEY: KEY}), stripe: () => { throw new Error('no Stripe here'); }});
  const acct = o => w.ctx.doPost({parameter: Object.assign({source: 'app_account', app_key: KEY, account: '7', signed_up_at: '1764600000', name: 'Pat', email: 'Pat@Example.com', how: 'password'}, o)});
  ok(acct({app_key: 'wrong'}).ok === false && acct({app_key: ''}).ok === false && !w.sheets['App sign-ups'], 'signups: without the right key nothing is written');
  ok(acct({account: 'x'}).ok === false && acct({how: 'magic'}).ok === false && acct({email: 'nope'}).ok === false && acct({signed_up_at: 'soon'}).ok === false, 'signups: a bad account id, way in, email or date is refused');
  ok(acct({}).ok === true, 'signups: a free password account is added');
  const tab = () => w.sheets['App sign-ups'];
  let r = tab().row(2, 6);
  ok(tab().getLastRow() === 2 && r[1] === '7' && r[2] === 'Pat' && r[3] === 'pat@example.com' && r[4] === 'password' && new Date(r[0]).getTime() === 1764600000000, 'signups: the row has the date, account, name, email and way in ' + JSON.stringify(r));
  ok(acct({name: 'Pat B'}).ok === true && tab().getLastRow() === 2 && tab().row(2, 6)[2] === 'Pat B', 'signups: the same account again updates its row, no second row');
  ok(acct({account: '8', email: '', name: '', how: 'passkey'}).ok === true && tab().getLastRow() === 3 && tab().row(3, 6)[3] === '(passkey, no email)', 'signups: a passkey account (no email) still gets a row');
  ok(acct({account: '9', name: '=HYPERLINK("x")'}).ok === true && tab().row(4, 6)[2] === "'=HYPERLINK(\"x\")", 'signups: a name starting with = is stored as text');
}

// ======================= 5a2. App sign-ups tab: member health columns, to the right of the first six =======================
{
  const KEY = 'app-key-0123456789abcdef';
  const w = world({props: Object.assign({}, PROPS, {APP_SHEET_KEY: KEY}), stripe: () => { throw new Error('no Stripe here'); }});
  const base = {source: 'app_account', app_key: KEY, account: '7', signed_up_at: '1764600000', name: 'Pat', email: 'pat@example.com', how: 'password'};
  const H = {plan: 'p5', stocks: '3', reads_used: '2', devices: '1', alerts_on: '3', saved: '4', last_active: '2026-12-01', days_since_signup: '2', status: 'set up'};
  const acct = o => w.ctx.doPost({parameter: Object.assign({}, base, o)});
  const tab = () => w.sheets['App sign-ups'];
  ok(acct({}).ok === true && tab().row(1, 16).join() === 'signed_up_at,account,name,email,how,added_to_sheet,plan,stocks,reads_used,notification_devices,alerts_on,saved,last_active,days_since_signup,status,health_updated',
    'health: the header keeps the six columns and adds the health columns on the right ' + JSON.stringify(tab().row(1, 16)));
  ok(tab().row(2, 16).slice(6).every(v => v === ''), 'health: a post without health (an older app) leaves those cells blank');
  const added = tab().get(2, 6);
  ok(acct(H).ok === true, 'health: a post with health is taken');
  let r = tab().row(2, 16);
  ok(tab().getLastRow() === 2 && r[6] === 'p5' && r[7] === 3 && r[8] === 2 && r[9] === 1 && r[10] === 3 && r[11] === 4 && r[12] === '2026-12-01' && r[13] === 2 && r[14] === 'set up' && isDate(r[15]),
    'health: the same row gets plan, stocks, reads, devices, alerts on, saved, last active, days, status and when ' + JSON.stringify(r));
  ok(r[5] === added, 'health: added_to_sheet is kept');
  ok(acct({name: 'Pat B'}).ok === true && tab().row(2, 16)[14] === 'set up' && tab().row(2, 16)[2] === 'Pat B', 'health: a later post without health keeps the health cells');
  ok(acct(Object.assign({}, H, {status: 'quiet 7+ days', days_since_signup: '9'})).ok === true && tab().row(2, 16)[14] === 'quiet 7+ days' && tab().row(2, 16)[13] === 9, 'health: a new status replaces the old one');
  ok(acct(Object.assign({}, H, {status: 'doing great'})).ok === false && acct(Object.assign({}, H, {plan: 'gold'})).ok === false &&
    acct(Object.assign({}, H, {stocks: '-1'})).ok === false && acct(Object.assign({}, H, {last_active: 'yesterday'})).ok === false && tab().row(2, 16)[14] === 'quiet 7+ days',
    'health: an unknown status or plan, a bad count or date is refused and changes nothing');
  ok(acct(Object.assign({}, H, {account: '8', status: 'no stocks yet', stocks: '0', last_active: ''})).ok === true && tab().getLastRow() === 3 && tab().row(3, 16)[14] === 'no stocks yet',
    'health: a new account with health gets a full row');
  ok(acct(Object.assign({}, H, {app_key: 'wrong', account: '9'})).ok === false && tab().getLastRow() === 3, 'health: without the key nothing is written');
}

// ======================= 5a3. the app's funnel counts (appFunnel_): the Visits tab, same rows and columns =======================
{
  const KEY = 'app-key-0123456789abcdef';
  const w = world({props: Object.assign({}, PROPS, {APP_SHEET_KEY: KEY}), stripe: () => { throw new Error('no Stripe here'); }});
  const fun = o => w.ctx.doPost({parameter: Object.assign({source: 'app_funnel', app_key: KEY, day: '2026-12-02', src: 'tiktok', visit: '5', tour: '1', crawl: '2', form: '3', join: '1', checkout: '1'}, o)});
  const vis = () => w.sheets.Visits;
  ok(fun({app_key: 'nope'}).ok === false && !vis(), 'funnel: without the key nothing is written');
  ok(fun({src: 'Tik Tok!'}).ok === false && fun({day: 'today'}).ok === false && fun({visit: '-2'}).ok === false && fun({visit: '1.5'}).ok === false && !vis(),
    'funnel: a bad source, day or count is refused');
  ok(fun({}).ok === true, 'funnel: a batch is taken');
  ok(vis().row(1, 8).join() === 'day,source,visits,saw_tour,saw_crawler,reached_form,joined_free,started_checkout', 'funnel: the Visits header is unchanged');
  ok(vis().row(2, 8).slice(1).join() === 'tiktok,5,1,2,3,1,1' && String(vis().get(2, 1)) === '2026-12-02', 'funnel: one row for the day and source with each count ' + JSON.stringify(vis().row(2, 8)));
  fun({visit: '2', tour: '', crawl: '0', form: '0', join: '0', checkout: '1'});
  ok(vis().row(2, 8).slice(2).join() === '7,1,2,3,1,2' && vis().getLastRow() === 2, 'funnel: a later batch adds to the same row (blank counts as 0) ' + JSON.stringify(vis().row(2, 8)));
  ok(fun({src: 'direct', visit: '1', tour: '0', crawl: '0', form: '0', join: '0', checkout: '0'}).ok === true && vis().rowsWhere(2, v => v === 'direct').length === 1, 'funnel: another source gets its own row');
  const n = vis().getLastRow();
  ok(fun({src: 'ig', visit: '0', tour: '0', crawl: '0', form: '0', join: '0', checkout: '0'}).ok === true && vis().getLastRow() === n, 'funnel: an all-zero batch adds no row');
}

// ======================= 5b. the app's phones (appRow_): only with the key, never swapping a waitlist row's number =======================
{
  const KEY = 'app-key-0123456789abcdef';
  const w = world({props: Object.assign({}, PROPS, {APP_SHEET_KEY: KEY}), stripe: () => { throw new Error('no Stripe here'); }});
  w.ctx.CacheService.getScriptCache = () => ({get: () => null, put() {}});
  const TXT = 'Text me at this number when the Crawler app updates, including by automated means. Reply STOP to opt out.';
  const app = o => w.ctx.doPost({parameter: Object.assign({source: 'app', tier: 'app', app_key: KEY, name: 'Pat', texts: 'yes', consent_text: TXT}, o)});
  const page = o => w.ctx.doPost({parameter: Object.assign({consent: 'yes', consent_text: 'I agree (email)', tier: 'waitlist', source: 'tiktok'}, o)});
  const wl = () => w.sheets.Waitlist;
  const rowOf = e => { const r = wl().rowsWhere(4, v => String(v).replace(/^'/, '') === e); return r.length === 1 ? wl().row(r[0], 11) : r.length; };

  ok(app({email: 'pat@example.com', phone: '+13125550188', app_key: 'wrong'}).ok === false && app({email: 'pat@example.com', phone: '+13125550188', app_key: ''}).ok === false && !wl(),
    'app: without the right key nothing is written');
  const w2 = world({props: PROPS, stripe: () => { throw new Error('none'); }});
  ok(w2.ctx.doPost({parameter: {source: 'app', app_key: '', email: 'pat@example.com', phone: '+13125550188', texts: 'yes', consent_text: TXT}}).ok === false, 'app: refused when APP_SHEET_KEY is not set');
  ok(app({email: 'pat@example.com', phone: '312 555 0188'}).ok === false && app({email: 'nope', phone: '+13125550188'}).ok === false && app({email: 'pat@example.com', phone: '+13125550188', consent_text: ''}).ok === false,
    'app: a number not in E.164, a bad email or texts without consent words are refused');

  ok(app({email: 'Pat@Example.com', phone: '+13125550188'}).ok === true, 'app: a new account with a phone and the tick');
  let r = rowOf('pat@example.com');
  ok(r[2] === "'+13125550188" && r[4] === 'app' && r[5] === 'app' && r[6] === 'texts' && r[7] === TXT, 'app: a new row with tier and source app, texts consent and its words ' + JSON.stringify(r));
  app({email: 'pat@example.com', phone: '+16465550199'});
  r = rowOf('pat@example.com');
  ok(wl().getLastRow() === 2 && r[2] === "'+16465550199" && r[9] === 2, 'app: a changed number replaces the old one on the app\'s row');
  app({email: 'pat@example.com', phone: '+13125550188', texts: 'no', consent_text: ''});
  ok(rowOf('pat@example.com')[2] === "'+16465550199", 'app: texts off for a number the row no longer has changes nothing');
  app({email: 'pat@example.com', phone: '+16465550199', texts: 'no', consent_text: ''});
  r = rowOf('pat@example.com');
  ok(r[2] === '' && r[6] === 'no' && r[7] === '', 'app: texts off clears the phone and the consent');
  ok(app({email: 'nobody@example.com', phone: '+16465550100', texts: 'no', consent_text: ''}).ok === true && rowOf('nobody@example.com') === 0, 'app: texts off for an email with no row adds nothing');

  // a waitlist row with its own phone: the app never swaps it, and texts off for that same number clears only the texts part
  page({email: 'wl@example.com', phone: '+13125550111', consent_text: "I agree (email) | Text me at this number about the Crawler. Reply STOP to opt out."});
  app({email: 'wl@example.com', phone: '+19995550000'});
  r = rowOf('wl@example.com');
  ok(r[2] === "'+13125550111" && /about the Crawler/.test(r[7]) && r[4] === 'free' && r[5] === 'tiktok', 'app: someone typing a waitlist email with another phone can\'t swap the row\'s number');
  app({email: 'wl@example.com', phone: '+13125550111'});
  r = rowOf('wl@example.com');
  ok(r[7] === 'I agree (email) | ' + TXT && r[6] === 'yes', 'app: the same number again: the texts words become the app\'s, the email consent stays');
  app({email: 'wl@example.com', phone: '+13125550111', texts: 'no', consent_text: ''});
  r = rowOf('wl@example.com');
  ok(r[2] === '' && r[7] === 'I agree (email)' && r[6] === 'yes', 'app: texts off on a waitlist row removes the phone and the texts words, keeps the email consent');
  // a waitlist row with no phone gets the app's number
  page({email: 'np@example.com'});
  app({email: 'np@example.com', phone: '+13125550122'});
  r = rowOf('np@example.com');
  ok(r[2] === "'+13125550122" && r[7] === 'I agree (email) | ' + TXT && r[4] === 'free', 'app: a waitlist row with no phone gets the app\'s number and texts words, tier kept');
}

// ======================= 5c. Paid phone (D) from the Waitlist when Stripe has none =======================
{
  const state = {subs: true, customers: true, subsData};
  const w = world({props: PROPS, stripe: stripeFake(state)}); const sh = oldPaidTab(w);
  const wl = w.sheets.Waitlist;
  wl.appendRow([w.date(Date.now()), w.date(Date.now()), "'+16465550155", 'ben@example.com', 'app', 'app', 'texts', 'Text me', '', 1, '']);
  wl.appendRow([w.date(Date.now()), w.date(Date.now()), "'+16465550166", 'leo@example.com', 'free', 'tiktok', 'yes', 'x', '', 1, '']);
  wl.set(2, 3, "'+16465550177");                                 // Ann: Stripe gave her phone, so the Waitlist's is not used
  const dry = w.ctx.syncPaidDryRun();
  ok(/row 3 phone: \(blank\) -> \*\*\*66/.test(dry) && !/6465550166/.test(dry), 'paid phone: the dry run lists the fill, the number masked');
  w.ctx.syncPaid();
  ok(byKey(sh, 'sub_15')[3] === "'+16465550155", 'paid phone: a new row with no Stripe phone gets the Waitlist phone for its email');
  ok(byKey(sh, 'sub_legacy')[3] === "'+16465550166", 'paid phone: an older row with a blank phone gets it too');
  ok(byKey(sh, 'sub_5')[3] === "'+13125550100", 'paid phone: Stripe\'s phone wins');
  ok(byKey(sh, 'cs_kit_old')[3] === '', 'paid phone: no Waitlist phone, stays blank');
  sh.set(sh.rowsWhere(7, v => v === 'sub_15')[0], 4, "'+10000000000");
  w.ctx.syncPaid();
  ok(byKey(sh, 'sub_15')[3] === "'+10000000000", 'paid phone: a phone already in D is never changed');
}

// ======================= 6. the welcome once the app is hosted =======================
{
  const w = world({props: Object.assign({}, PROPS, {APP_URL: 'https://app.example.test/'}), stripe: () => { throw new Error('none'); }});
  const body = w.ctx.welcomeEmail_('Ann Buyer', '$5/mo', 5, PROPS.MANAGE_LINK);
  ok(/Hi Ann,/.test(body) && /Open the app: https:\/\/app\.example\.test\//.test(body) && /Sign in with this email address/.test(body) && !/opens soon/.test(body), 'welcome links the app once APP_URL is set');
  ok(!/\u2014/.test(SRC), 'Code.gs and Style.gs: no em dashes');
}
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
