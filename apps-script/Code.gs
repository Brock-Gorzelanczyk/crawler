/**
 * Web crawler sign-ups -> this Google Sheet, in three tabs:
 *   Waitlist : everyone who signs up on the page (one row per email). The page sends tier "waitlist", saved as "free".
 *              Older tiers ("founding $5/mo (checkout started)", "started $50 checkout", ...) still save as before.
 *              Once Stripe confirms a payment from the same email, the tier becomes "paid" (one-time) or
 *              "paid $5/mo" / "paid $15/mo" (subscriptions). The stocks column holds the tickers they want read next.
 *              The phone is optional; a repeat sign-up never changes the phone already on a row.
 *              The app (crawler_app/phones.py) posts here too, with source "app": a phone an account saved with the
 *              texts tick, or took away (texts off). See appRow_. Its new rows have tier and source "app" and
 *              sms_email_consent "texts" (texts only: the app's tick says nothing about emails).
 *   Visits   : how many people the page reached, one row per day and source (?src=): visits, saw the tour clip (no
 *              longer on the page), saw the crawler clip, reached the plans or the form, joined the waitlist, tapped a
 *              paid plan (Stripe checkout opened). Counts only: no phone, email, IP, cookie or device id is ever sent or kept.
 *              Since 2026-12-02 the app counts these for its own landing page and app (crawler_app/funnel.py) and posts
 *              them in batches with APP_SHEET_KEY (appFunnel_): visits, opened the app as a visitor (saw_tour), saw the
 *              clip or a Crawler read, reached the plans or the sign-in form, made an account (joined_free), started a
 *              Stripe checkout. Same rows, same columns.
 *   Paid     : only what Stripe confirms, pulled every 10 minutes (syncPaid). The page never writes here, so nobody can
 *              add themselves to Paid without paying.
 *              - One-time payments (the old $50 Crawler Kit and $249 Investor Edition): one row per paid Checkout Session.
 *              - Subscriptions ($5/mo, $15/mo): one row per subscription, keyed by its sub_ id in stripe_session (G),
 *                with the plan in product (J), the price per month in amount (E), the start date in paid_at (A), and
 *                status (M: active, past_due, canceled, ...), renews_or_ends (N: the next renewal, or the end date once
 *                it is cancelled) and cancels_at_period_end (O: yes / no / ended). Each sync updates these in place.
 *              phone (D): the one given at Stripe Checkout; when Stripe has none, the phone on the Waitlist row with
 *              the same email. A phone already in D is never changed.
 *              syncPaidDryRun() logs what syncPaid would write, without writing, emailing or changing anything.
 *
 * Setup: paste into Extensions > Apps Script of the sheet. Project Settings > Script properties: add
 * STRIPE_KEY = a Stripe *restricted* key, read-only, with these permissions and nothing else:
 *   Checkout Sessions: Read  (one-time payments, and the name and email from each subscription's checkout)
 *   Subscriptions: Read      (plan, status, renewal and end dates; without it, subscriptions fall back to one row per
 *                             checkout with no status, and syncPaid ends with an error that names this permission)
 *   Customers: Read          (optional: name and email for a subscription that did not start at a Payment Link checkout)
 *   APP_SHEET_KEY = a long random value; the app's SHEET_WEBHOOK_KEY on Railway holds the same one. Without it the
 *                   app's rows are refused, so nobody else can post as the app.
 * Run setup() once. Then Deploy > New deployment > Web app, Execute as: Me, Who has access: Anyone; the /exec URL is
 * the page's ENDPOINT. After changing this file: Deploy > Manage deployments > edit > Version: New version > Deploy.
 */
var WAIT = 'Waitlist', PAID = 'Paid';
var WAIT_HEAD = ['first_seen', 'last_seen', 'phone', 'email', 'tier', 'source', 'sms_email_consent', 'consent_text', 'timezone', 'times_submitted', 'stocks'];
var VISITS = 'Visits', VIS_HEAD = ['day', 'source', 'visits', 'saw_tour', 'saw_crawler', 'reached_form', 'joined_free', 'started_checkout'];
var EVENTS = {visit: 2, tour: 3, crawl: 4, form: 5, join: 6, checkout: 7};   // event -> column (0-based) in Visits
var PAID_HEAD = ['paid_at', 'name', 'email', 'phone', 'amount', 'currency', 'stripe_session', 'payment_link', 'delivered', 'product', 'github', 'customer',
  'status', 'renews_or_ends', 'cancels_at_period_end'];
var P = {paid_at: 0, name: 1, email: 2, phone: 3, amount: 4, currency: 5, key: 6, link: 7, delivered: 8, product: 9, github: 10, customer: 11,
  status: 12, renews: 13, cancels: 14};                                          // Paid column -> index (0-based)
// the Sheet's words for each tier the page sends. Anything else ("waitlist" from the page) is 'free'.
var TIERS = {
  founding_checkout_started: 'started $50 checkout',
  investor_checkout_started: 'started $249 checkout',
  founding_sub_checkout_started: 'founding $5/mo (checkout started)',
  founding_sub_interest: 'founding $5/mo (link not live yet)'
};
var LEGACY_SUB = 'Founding $5/mo';   // what older syncs wrote in product (J) for a $5 subscription checkout
var SKIP_STATUS = {incomplete: 1, incomplete_expired: 1};   // never paid: not listed until Stripe says otherwise
// an older tab gets the new header names (stocks on Waitlist K, customer on Paid L); the boxes start at L and Q, so both columns are free
function head_(sh, head) { if (sh.getRange(1, head.length).getValue() !== head[head.length - 1]) sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold'); }

// Spam limits: the web app URL is public, so anyone can post to it. One save per phone or email per minute,
// at most HOURLY_CAP saves an hour in all, and the tab stops taking rows past MAX_ROWS.
var HOURLY_CAP = 300, MAX_ROWS = 50000;

function tab_(name, head) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sh.getLastRow() === 0) { sh.appendRow(head); sh.setFrozenRows(1); sh.getRange(1, 1, 1, head.length).setFontWeight('bold'); }
  return sh;
}

// The last row with data in column A. The tabs carry totals boxes to the right of the table, and
// getLastRow()/appendRow count those too, so new rows would land below the box instead of under the table.
function lastRow_(sh) {
  var n = sh.getMaxRows(), c = sh.getRange(n, 1);
  if (c.getValue() !== '') return n;
  var r = c.getNextDataCell(SpreadsheetApp.Direction.UP).getRow();
  return r === 1 && sh.getRange(1, 1).getValue() === '' ? 0 : r;
}
// write rows starting at row `at` (adds sheet rows when needed, as appendRow would)
function putRows_(sh, at, vals) {
  var need = at + vals.length - 1 - sh.getMaxRows();
  if (need > 0) sh.insertRowsAfter(sh.getMaxRows(), Math.max(need, 100));
  sh.getRange(at, 1, vals.length, vals[0].length).setValues(vals);
}

function clean_(s, n) { return String(s == null ? '' : s).replace(/[\r\n\t]+/g, ' ').trim().slice(0, n || 200); }
// a cell that starts with = + - @ is read by Sheets as a formula; keep it text
function safe_(s) { s = String(s == null ? '' : s); return /^[=+\-@]/.test(s) ? "'" + s : s; }
// a cell as it was typed: without the apostrophe safe_ may have added
function plain_(s) { return String(s == null ? '' : s).replace(/^'/, ''); }

function throttled_(phone, email) {
  var c = CacheService.getScriptCache();
  var kp = phone ? 'p:' + phone : '', ke = 'e:' + Utilities.base64EncodeWebSafe(email).slice(0, 200);
  if ((kp && c.get(kp)) || c.get(ke)) return true;
  var hk = 'h:' + Math.floor(Date.now() / 3600000), n = +(c.get(hk) || 0);
  if (n >= HOURLY_CAP) return true;
  c.put(hk, String(n + 1), 3700); if (kp) c.put(kp, '1', 60); c.put(ke, '1', 60);
  return false;
}

// ---- a page event: one count added to today's row for its source ----
function countEvent_(p) {
  var col = EVENTS[p.ev]; if (!col) return out_({ok: false});
  var c = CacheService.getScriptCache(), hk = 'v:' + Math.floor(Date.now() / 3600000), n = +(c.get(hk) || 0);
  if (n >= 20000) return out_({ok: true});                       // an hourly cap: the URL is public
  c.put(hk, String(n + 1), 3700);
  var src = clean_(p.source, 40).toLowerCase().replace(/[^a-z0-9._-]/g, '') || 'direct';
  var day = Utilities.formatDate(new Date(), 'America/New_York', 'yyyy-MM-dd');
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return out_({ok: false});
  try {
    var sh = tab_(VISITS, VIS_HEAD), last = lastRow_(sh);
    var from = Math.max(2, last - 400), rows = last >= 2 ? sh.getRange(from, 1, last - from + 1, 2).getDisplayValues() : [];
    var at = -1;
    for (var i = rows.length - 1; i >= 0; i--) { if (rows[i][0] === day && rows[i][1] === src) { at = from + i; break; } }
    if (at < 0) { if (last > MAX_ROWS) return out_({ok: false}); at = last + 1; putRows_(sh, at, [[day, safe_(src), 0, 0, 0, 0, 0, 0]]); sh.getRange(at, 1).setNumberFormat('@').setValue(day); }
    var cell = sh.getRange(at, col + 1); cell.setValue((+cell.getValue() || 0) + 1);
    return out_({ok: true});
  } finally { lock.releaseLock(); }
}

// ---- the app's funnel counts (crawler_app/funnel.py), server side, with APP_SHEET_KEY: one post per day and source,
// each event's count added since the app's last post. Same Visits rows and columns as the page's own events.
function appFunnel_(p) {
  var key = PropertiesService.getScriptProperties().getProperty('APP_SHEET_KEY') || '';
  if (key.length < 20 || String(p.app_key || '') !== key) return out_({ok: false});
  var day = String(p.day || ''), src = String(p.src || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^[a-z0-9_-]{1,20}$/.test(src)) return out_({ok: false});
  var add = {}, any = false;
  for (var ev in EVENTS) {
    var n = p[ev] == null || p[ev] === '' ? 0 : +p[ev];
    if (!(n >= 0 && n <= 100000 && n === Math.floor(n))) return out_({ok: false});
    add[ev] = n; if (n) any = true;
  }
  if (!any) return out_({ok: true});
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return out_({ok: false});
  try {
    var sh = tab_(VISITS, VIS_HEAD), last = lastRow_(sh);
    var from = Math.max(2, last - 400), rows = last >= 2 ? sh.getRange(from, 1, last - from + 1, 2).getDisplayValues() : [];
    var at = -1;
    for (var i = rows.length - 1; i >= 0; i--) { if (rows[i][0] === day && rows[i][1] === src) { at = from + i; break; } }
    if (at < 0) { if (last > MAX_ROWS) return out_({ok: false}); at = last + 1; putRows_(sh, at, [[day, safe_(src), 0, 0, 0, 0, 0, 0]]); sh.getRange(at, 1).setNumberFormat('@').setValue(day); }
    var cells = sh.getRange(at, 3, 1, VIS_HEAD.length - 2), vals = cells.getValues()[0];
    for (var e2 in EVENTS) vals[EVENTS[e2] - 2] = (+vals[EVENTS[e2] - 2] || 0) + add[e2];
    cells.setValues([vals]);
    return out_({ok: true});
  } finally { lock.releaseLock(); }
}

// ---- the page posts here ----
function doPost(e) {
  var p = (e && e.parameter) || {};
  if (p.ev) return countEvent_(p);
  if (p.company) return out_({ok: true});                       // hidden bot field filled: drop it quietly
  if (p.source === 'app') return appRow_(p);
  if (p.source === 'app_account') return appAccount_(p);
  if (p.source === 'app_funnel') return appFunnel_(p);
  var phone = clean_(p.phone, 20), email = clean_(p.email, 254).toLowerCase();
  if ((phone && !/^\+\d{8,15}$/.test(phone)) || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || p.consent !== 'yes') return out_({ok: false});   // the phone is optional
  var stocks = clean_(p.stocks, 120).toUpperCase().replace(/[^A-Z0-9. -]/g, '').replace(/\s+/g, ' ').trim();
  if (throttled_(phone, email)) return out_({ok: true});
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return out_({ok: false});
  try {
    var sh = tab_(WAIT, WAIT_HEAD), last = lastRow_(sh);
    if (last > MAX_ROWS) return out_({ok: false});
    var tier = TIERS[p.tier] || 'free';
    head_(sh, WAIT_HEAD);
    var now = new Date();
    var rows = last > 1 ? sh.getRange(2, 1, last - 1, WAIT_HEAD.length).getValues() : [];
    // one row per email. Matching on the phone too would let anyone who knows a number change that row's email.
    var at = -1;
    for (var i = 0; i < rows.length; i++) { if (plain_(rows[i][3]).toLowerCase() === email) { at = i; break; } }
    var consent = safe_(clean_(p.consent_text, 600));
    if (at >= 0) {
      var r = rows[at], had = plain_(r[2]);
      r[1] = now;                                                  // the email is the match, so it never changes
      if (!/^paid/.test(r[4]) && (tier !== 'free' || !/checkout|founding/.test(r[4]))) r[4] = tier;   // a newer checkout replaces an older one; paid, checkout and founding rows never go back to free
      // A repeat sign-up never changes the phone already on the row, so someone typing another person's email can't
      // swap in their own number. A phone is added only to a row that has none. The consent text is replaced only
      // when it covers what the row holds: no phone on the row, or the same phone again.
      if (!had && phone) { r[2] = safe_(phone); r[7] = consent; }
      else if (!had || had === phone) r[7] = consent;
      r[6] = 'yes'; r[9] = (+r[9] || 1) + 1;
      if (stocks) r[10] = safe_(stocks);
      sh.getRange(at + 2, 1, 1, WAIT_HEAD.length).setValues([r]);
    } else {
      putRows_(sh, last + 1, [[now, now, safe_(phone), safe_(email), tier, safe_(clean_(p.source, 80)), 'yes', consent,
        safe_(clean_(p.tz, 60)), 1, safe_(stocks)]]);
    }
    return out_({ok: true});
  } finally {
    lock.releaseLock();
  }
}

// ---- the app posts here (crawler_app/phones.py sheet_post), server side, with APP_SHEET_KEY ----
// texts "yes": the account saved this phone with the texts tick. texts "no": it removed the phone, turned texts off or
// deleted the account. One row per email, as for the page. A new phone replaces the row's phone only on a row the app
// made (or a row with no phone, or the same phone), so a waitlist row's own number is never swapped by an app account
// that typed someone else's email. Texts off clears the texts consent, and the phone, only when it is the phone sent.
function appRow_(p) {
  var key = PropertiesService.getScriptProperties().getProperty('APP_SHEET_KEY') || '';
  if (key.length < 20 || String(p.app_key || '') !== key) return out_({ok: false});
  var phone = clean_(p.phone, 20), email = clean_(p.email, 254).toLowerCase(), on = p.texts === 'yes';
  var consent = on ? safe_(clean_(p.consent_text, 600)) : '';
  if (!/^\+\d{8,15}$/.test(phone) || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || (on && !consent)) return out_({ok: false});
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return out_({ok: false});
  try {
    var sh = tab_(WAIT, WAIT_HEAD), last = lastRow_(sh);
    head_(sh, WAIT_HEAD);
    var now = new Date(), rows = last > 1 ? sh.getRange(2, 1, last - 1, WAIT_HEAD.length).getValues() : [], at = -1;
    for (var i = 0; i < rows.length; i++) { if (plain_(rows[i][3]).toLowerCase() === email) { at = i; break; } }
    // the row's consent words without any texts part (the page's and the app's texts boxes both start "Text me")
    var noTexts = function (t) { return String(t || '').split(' | ').filter(function (x) { return x && !/^'?Text me/.test(x); }).join(' | '); };
    if (at < 0) {
      if (!on) return out_({ok: true});
      if (last > MAX_ROWS) return out_({ok: false});
      putRows_(sh, last + 1, [[now, now, safe_(phone), safe_(email), 'app', 'app', 'texts', consent, '', 1, '']]);
      return out_({ok: true});
    }
    var r = rows[at], had = plain_(r[2]), fromApp = plain_(r[5]) === 'app';
    r[1] = now;
    if (on && (!had || had === phone || fromApp)) {
      r[2] = safe_(phone);
      if (fromApp) { r[6] = 'texts'; r[7] = consent; }
      else { var rest = noTexts(r[7]); r[7] = rest ? rest + ' | ' + consent : consent; }
      r[9] = (+r[9] || 1) + 1;
    } else if (!on && had === phone) {
      r[2] = '';
      if (fromApp) { r[6] = 'no'; r[7] = ''; } else r[7] = noTexts(r[7]);
    }
    sh.getRange(at + 2, 1, 1, WAIT_HEAD.length).setValues([r]);
    return out_({ok: true});
  } finally {
    lock.releaseLock();
  }
}

// ---- App sign-ups tab: every account made in the app (free included), one row per account ----
// The app (crawler_app/signups.py) posts each new account once, server side, with APP_SHEET_KEY; it marks the account
// sent only on {ok: true}, so a miss is sent again. A repeat post for an account already on the tab updates that row.
// Member health (2026-12-02), to the right of the first six columns: the app posts each account again when these change
// and once a day. plan, stocks followed, Crawler reads finished, devices with notifications on, followed stocks with
// alerts on, saved items, the day last active, days since sign-up, and status: set up (stocks, notifications and a
// read), no stocks yet, no notifications, hasn't read yet, quiet 7+ days. A post without them (an older app) keeps
// the row's health cells as they are. health_updated is when they were last posted.
// Header names are for reading only: the app posts by field and this code writes by column position (2026-12-02: plain
// headers in place of the field names, with the look from styleSignups below).
var SIGNUPS = 'App sign-ups', SIGNUP_HEAD = ['Signed up', 'Account', 'Name', 'Email', 'Signs in with', 'Added to sheet',
  'Plan', 'Stocks', 'Reads', 'Notification devices', 'Alerts on', 'Saved', 'Last active', 'Days since sign-up', 'Status', 'Updated'];
var HEALTH_KEYS = ['plan', 'stocks', 'reads_used', 'devices', 'alerts_on', 'saved', 'last_active', 'days_since_signup', 'status'];
var HEALTH_STATUS = ['set up', 'no stocks yet', 'no notifications', "hasn't read yet", 'quiet 7+ days'];
// the health cells from a post, or null when the post has none (or any of them is off)
function health_(p) {
  if (p.status == null || p.status === '') return null;
  if (HEALTH_STATUS.indexOf(String(p.status)) < 0 || ['free', 'p5', 'p15', 'owner'].indexOf(String(p.plan)) < 0) return null;
  var out = [String(p.plan)];
  var nums = ['stocks', 'reads_used', 'devices', 'alerts_on', 'saved'];
  for (var i = 0; i < nums.length; i++) { var n = +p[nums[i]]; if (!(n >= 0 && n <= 1e6 && n === Math.floor(n))) return null; out.push(n); }
  var last = String(p.last_active || '');
  if (last && !/^\d{4}-\d{2}-\d{2}$/.test(last)) return null;
  var days = +p.days_since_signup; if (!(days >= 0 && days <= 1e5 && days === Math.floor(days))) return null;
  out.push(last, days, String(p.status), new Date());
  return out;
}
function appAccount_(p) {
  var key = PropertiesService.getScriptProperties().getProperty('APP_SHEET_KEY') || '';
  if (key.length < 20 || String(p.app_key || '') !== key) return out_({ok: false});
  var acct = clean_(p.account, 12), email = clean_(p.email, 254).toLowerCase(), how = clean_(p.how, 20);
  var when = new Date(+p.signed_up_at * 1000);
  if (!/^\d{1,12}$/.test(acct) || isNaN(when.getTime()) || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) ||
      ['password', 'passkey', 'email code'].indexOf(how) < 0) return out_({ok: false});
  var hl = health_(p);
  if (!hl && p.status) return out_({ok: false});
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return out_({ok: false});
  try {
    var sh = tab_(SIGNUPS, SIGNUP_HEAD), last = lastRow_(sh), W = SIGNUP_HEAD.length;
    head_(sh, SIGNUP_HEAD);
    var row = [when, acct, safe_(clean_(p.name, 60)), safe_(email || '(passkey, no email)'), how, new Date()];
    var ids = last > 1 ? sh.getRange(2, 2, last - 1, 1).getValues() : [];
    for (var i = 0; i < ids.length; i++) {
      if (plain_(ids[i][0]) === acct) {
        var had = sh.getRange(i + 2, 1, 1, W).getValues()[0];
        row[5] = had[5] || row[5];
        sh.getRange(i + 2, 1, 1, W).setValues([row.concat(hl || had.slice(6, W))]);
        return out_({ok: true});
      }
    }
    if (last > MAX_ROWS) return out_({ok: false});
    putRows_(sh, last + 1, [row.concat(hl || ['', '', '', '', '', '', '', '', '', ''])]);
    return out_({ok: true});
  } finally {
    lock.releaseLock();
  }
}

// ---- The App sign-ups tab's look (Brock 2026-12-02: "make the app sign ups page look alot better"). Run styleSignups
// once from the editor (Run menu). It styles whole columns from row 2 down, so rows added later get the same look.
// Colors are the app's own: ink #1f2328, the Founder pink #b0149a on #fff0fb.
var SIGNUP_STATUS_COLORS = [['set up', '#e6f4ea', '#137333'], ['no notifications', '#fef7e0', '#8a5a00'],
  ["hasn't read yet", '#fff0e1', '#b3541e'], ['no stocks yet', '#fff0e1', '#b3541e'], ['quiet 7+ days', '#fce8e6', '#c5221f']];
var SIGNUP_PLAN_COLORS = [['owner', '#fff0fb', '#b0149a'], ['p15', '#e8eefc', '#1f4fd1'], ['p5', '#e8eefc', '#1f4fd1'], ['free', '#f1f3f4', '#5f646b']];
var SIGNUP_WIDTHS = [110, 76, 170, 250, 104, 108, 72, 70, 66, 98, 76, 66, 104, 92, 140, 128];
function styleSignups() {
  var sh = tab_(SIGNUPS, SIGNUP_HEAD), W = SIGNUP_HEAD.length;
  sh.getRange(1, 1, 1, W).setValues([SIGNUP_HEAD]);
  var rows = Math.max(sh.getMaxRows(), 1000);
  if (sh.getMaxRows() < rows) sh.insertRowsAfter(sh.getMaxRows(), rows - sh.getMaxRows());
  var all = sh.getRange(1, 1, rows, W), body = sh.getRange(2, 1, rows - 1, W), head = sh.getRange(1, 1, 1, W);
  all.setFontFamily('IBM Plex Sans').setFontSize(11).setFontColor('#1f2328').setVerticalAlignment('middle').setWrap(false);
  head.setBackground('#1f2328').setFontColor('#ffffff').setFontWeight('bold').setFontSize(11).setHorizontalAlignment('center').setWrap(true);
  sh.setRowHeight(1, 40); sh.setRowHeightsForced(2, rows - 1, 28);
  sh.setFrozenRows(1); sh.setFrozenColumns(3);
  SIGNUP_WIDTHS.forEach(function (w, i) { sh.setColumnWidth(i + 1, w); });
  // dates that read like dates; counts centered
  sh.getRange(2, 1, rows - 1, 1).setNumberFormat('mmm d, yyyy');
  sh.getRange(2, 6, rows - 1, 1).setNumberFormat('mmm d, yyyy');
  sh.getRange(2, 16, rows - 1, 1).setNumberFormat('mmm d, h:mm am/pm').setFontColor('#5f646b');
  sh.getRange(2, 2, rows - 1, 1).setHorizontalAlignment('center').setFontColor('#5f646b');
  sh.getRange(2, 3, rows - 1, 1).setFontWeight('bold');
  sh.getRange(2, 4, rows - 1, 1).setFontColor('#1f4fd1');
  sh.getRange(2, 5, rows - 1, 1).setHorizontalAlignment('center').setFontColor('#5f646b');
  sh.getRange(2, 7, rows - 1, 9).setHorizontalAlignment('center');
  sh.getRange(2, 15, rows - 1, 1).setFontWeight('bold');
  // zebra rows (one banding, made fresh each run)
  sh.getBandings().forEach(function (b) { b.remove(); });
  all.applyRowBanding(SpreadsheetApp.BandingTheme.LIGHT_GREY, true, false)
     .setHeaderRowColor('#1f2328').setFirstRowColor('#ffffff').setSecondRowColor('#f6f7f8');
  // Status and Plan as colored tags; this tab's own rules are replaced, nothing else is touched
  var col = function (c) { return sh.getRange(2, c, rows - 1, 1); };
  var rules = [];
  SIGNUP_STATUS_COLORS.forEach(function (x) { rules.push(SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(x[0]).setBackground(x[1]).setFontColor(x[2]).setRanges([col(15)]).build()); });
  SIGNUP_PLAN_COLORS.forEach(function (x) { rules.push(SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(x[0]).setBackground(x[1]).setFontColor(x[2]).setBold(true).setRanges([col(7)]).build()); });
  // zero notification devices in soft red, so who to nudge stands out
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenNumberEqualTo(0).setFontColor('#c5221f').setRanges([col(10)]).build());
  sh.setConditionalFormatRules(rules);
  sh.setTabColor('#b0149a');
  return 'styled ' + (lastRow_(sh) - 1) + ' rows';
}
function doGet() { return out_({ok: true}); }
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

// ======================================================================================================
// ---- Paid tab: one-time payments and subscriptions from Stripe (read-only calls) ----
// ======================================================================================================
function syncPaid() { return paidSync_(false); }
// Logs what syncPaid would do right now (rows to add, cells to update, the box move, emails, PAID_SINCE) and
// writes, emails and changes nothing. Emails and names in the log are masked. Run it from the editor; read View > Logs.
function syncPaidDryRun() { var out = paidSync_(true); Logger.log(out); return out; }

function stripeGet_(key, path) {
  var res = UrlFetchApp.fetch('https://api.stripe.com/v1/' + path, {headers: {Authorization: 'Bearer ' + key}, muteHttpExceptions: true});
  var code = res.getResponseCode(), body = {};
  try { body = JSON.parse(res.getContentText()); } catch (e) {}
  return {code: code, body: body, text: code === 200 ? '' : res.getContentText().slice(0, 300)};
}
// $5/mo, $15/mo, $50/yr ... from a Stripe price in cents and its interval
function planLabel_(cents, interval) {
  var d = (+cents || 0) / 100, money = d % 1 ? d.toFixed(2) : String(d);
  return '$' + money + '/' + ({month: 'mo', year: 'yr', week: 'wk', day: 'day'}[interval] || interval || 'mo');
}
function isSubRow_(r) { return r[P.status] !== '' || r[P.product] === LEGACY_SUB || /\/(mo|yr|wk|day)$/.test(r[P.product]) || /^sub_/.test(r[P.key]); }
function mask_(email) {
  var m = String(email || '').match(/^(.)[^@]*@(.)[^.]*(\..+)$/);
  return m ? m[1] + '***@' + m[2] + '***' + m[3] : (email ? '***' : '(none)');
}
function maskPhone_(p) { p = plain_(p); return p ? '***' + p.slice(-2) : '(blank)'; }
// email -> phone from the Waitlist tab (rows with a phone), for Paid rows Stripe gave no phone
function waitPhones_(ss) {
  var sh = ss.getSheetByName(WAIT), out = {}, last = sh ? lastRow_(sh) : 0;
  if (last < 2) return out;
  sh.getRange(2, 1, last - 1, 4).getValues().forEach(function (r) {
    var ph = plain_(r[2]), em = plain_(r[3]).toLowerCase();
    if (ph && em && !out[em]) out[em] = ph;
  });
  return out;
}
function maskName_(n) { n = String(n || '').trim(); return n ? n[0] + '.' : '(none)'; }
function ymd_(v) { return v instanceof Date ? Utilities.formatDate(v, 'America/New_York', 'yyyy-MM-dd') : String(v === '' || v == null ? '(blank)' : v); }
// dates match to the second (a date read back from the Sheet can differ by a millisecond)
function sameCell_(a, b) { return a instanceof Date || b instanceof Date ? (a instanceof Date && b instanceof Date && Math.round(a.getTime() / 1000) === Math.round(b.getTime() / 1000)) : String(a) === String(b); }

// The Paid tab's columns M:O held the "Sales" box (Style.gs) until subscriptions needed them; the box now lives at Q.
// Returns 'ready' when M:O hold the subscription columns (moving the old box first when it is there), 'move' or 'add'
// in a dry run (what it would do), false when M:O hold something else.
function paidLayout_(sh, dry, log) {
  var m = sh.getRange('M1:O11').getDisplayValues();
  if (m[0][0] === PAID_HEAD[12]) return 'ready';
  var oldBox = m[0][0] === 'Sales' && m[6][0] === 'product';
  var empty = m.every(function (r) { return r.every(function (c) { return c === ''; }); });
  if (!oldBox && !empty) { log.push('NEEDS YOU: Paid M1:O11 holds something that is not the old Sales box, so the subscription columns (status, renews_or_ends, cancels_at_period_end) were not added. Move it, then run syncPaid.'); return false; }
  if (dry) { log.push((oldBox ? 'Layout: would move the Sales box from M1:O11 to Q1 and ' : 'Layout: would ') + 'add the headers status, renews_or_ends, cancels_at_period_end at M1:O1'); return oldBox ? 'move' : 'add'; }
  if (oldBox) { var box = sh.getRange('M1:O11'); box.breakApart(); box.clear(); }
  sh.getRange(1, 13, 1, 3).setValues([PAID_HEAD.slice(12)]).setFontWeight('bold');
  if (oldBox) log.push('Layout: Sales box moved from M1:O11. ' + (typeof paidBox_ === 'function' ? paidBox_(sh) : 'Run styleSheets to redraw it at Q1.'));
  else log.push('Layout: added status, renews_or_ends, cancels_at_period_end at M1:O1');
  return 'ready';
}

function paidSync_(dry) {
  var props = PropertiesService.getScriptProperties(), key = props.getProperty('STRIPE_KEY'), log = [], problems = [];
  if (!key) throw new Error('Add STRIPE_KEY (a restricted, read-only key) in Project Settings > Script properties');
  if (dry) log.push('syncPaidDryRun: nothing below was written, emailed or changed. Emails and names are masked.');
  var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = dry ? ss.getSheetByName(PAID) : tab_(PAID, PAID_HEAD);
  if (!sh) log.push('Paid tab: missing, would be created with the header ' + PAID_HEAD.join(', '));
  var layout = sh ? paidLayout_(sh, dry, log) : 'add', subCols = !!layout;
  if (sh && !dry) head_(sh, PAID_HEAD.slice(0, 12));              // an older tab gets the customer column at L
  var last = sh ? lastRow_(sh) : 0;
  var width = layout === 'ready' ? PAID_HEAD.length : 12;        // M:O are read only once they hold the subscription columns
  var rows = last > 1 ? sh.getRange(2, 1, last - 1, width).getValues() : [];
  rows.forEach(function (r) { while (r.length < PAID_HEAD.length) r.push(''); });
  var byKey = {};
  rows.forEach(function (r, i) { if (r[P.key]) byKey[r[P.key]] = i; });

  // 1. completed Checkout Sessions since PAID_SINCE: one-time payments become rows; subscription checkouts give each
  //    subscription its buyer's name and email
  var since = +(props.getProperty('PAID_SINCE') || 0), newest = since, add = [], upd = [], subSess = {}, nSess = 0, after = '';
  for (var page = 0; page < 20; page++) {
    var res = stripeGet_(key, 'checkout/sessions?limit=100&status=complete' + (since ? '&created[gte]=' + since : '') + (after ? '&starting_after=' + after : ''));
    if (res.code !== 200) throw new Error('Stripe ' + res.code + ' on checkout sessions' + (res.code === 401 || res.code === 403 ? ' (STRIPE_KEY needs "Checkout Sessions: Read")' : '') + ': ' + res.text);
    var data = res.body.data || []; nSess += data.length;
    data.forEach(function (s) {
      if (s.mode === 'subscription') {
        if (s.subscription && (s.payment_status === 'paid' || s.payment_status === 'no_payment_required')) {
          var id = typeof s.subscription === 'string' ? s.subscription : s.subscription.id;
          if (!subSess[id]) subSess[id] = s;
        }
        return;
      }
      if (s.payment_status !== 'paid' || byKey[s.id] != null) return;
      var d = s.customer_details || {};
      add.push([new Date(s.created * 1000), safe_(clean_(d.name, 120)), safe_(clean_(d.email, 254).toLowerCase()), safe_(clean_(d.phone, 20)),
        (s.amount_total || 0) / 100, String(s.currency || '').toUpperCase(), s.id, s.payment_link || '', '',
        (s.amount_total || 0) >= 20000 ? 'Investor Edition' : 'Crawler Kit', safe_(githubField_(s)),
        typeof s.customer === 'string' ? s.customer : (s.customer || {}).id || '', '', '', '']);
      byKey[s.id] = -1;
      if (s.created > newest) newest = s.created;
    });
    if (!res.body.has_more || !data.length) break;
    after = data[data.length - 1].id;
  }
  log.push('Stripe: Checkout Sessions read OK (' + nSess + ' completed since ' + (since ? ymd_(new Date(since * 1000)) : 'the start') + ')');

  // 2. every subscription: one row each, kept up to date
  var subs = [], subErr = '';
  after = '';
  for (page = 0; page < 20; page++) {
    var sr = stripeGet_(key, 'subscriptions?status=all&limit=100' + (after ? '&starting_after=' + after : ''));
    if (sr.code === 401 || sr.code === 403) { subErr = 'STRIPE_KEY needs "Subscriptions: Read" (Stripe ' + sr.code + ' on subscriptions)'; break; }
    if (sr.code !== 200) throw new Error('Stripe ' + sr.code + ' on subscriptions: ' + sr.text);
    subs = subs.concat(sr.body.data || []);
    if (!sr.body.has_more || !(sr.body.data || []).length) break;
    after = sr.body.data[sr.body.data.length - 1].id;
  }
  log.push(subErr ? 'Stripe: ' + subErr : 'Stripe: Subscriptions read OK (' + subs.length + ')');

  if (subErr || !subCols) {
    // fall back to the old way so nobody who paid is missing: one row per subscription checkout, no status yet
    Object.keys(subSess).forEach(function (id) {
      var s = subSess[id], d = s.customer_details || {};
      if (byKey[s.id] != null || byKey[id] != null) return;
      add.push([new Date(s.created * 1000), safe_(clean_(d.name, 120)), safe_(clean_(d.email, 254).toLowerCase()), safe_(clean_(d.phone, 20)),
        (s.amount_subtotal != null ? s.amount_subtotal : s.amount_total || 0) / 100, String(s.currency || '').toUpperCase(), s.id, s.payment_link || '', '',
        planLabel_(s.amount_subtotal != null ? s.amount_subtotal : s.amount_total, 'month'), '', typeof s.customer === 'string' ? s.customer : (s.customer || {}).id || '', '', '', '']);
      byKey[s.id] = -1;
      if (s.created > newest) newest = s.created;
    });
  } else {
    var custOk = true;
    subs.forEach(function (sub) {
      if (SKIP_STATUS[sub.status]) return;
      var item = ((sub.items || {}).data || [])[0] || {}, price = item.price || item.plan || {};
      var cents = price.unit_amount != null ? price.unit_amount : price.amount, interval = (price.recurring || {}).interval || price.interval || 'month';
      var plan = planLabel_(cents, interval), amount = (+cents || 0) * (item.quantity || 1) / 100;
      var periodEnd = sub.current_period_end || item.current_period_end;   // newer Stripe API versions keep it on the item
      var ended = sub.status === 'canceled', ends = ended ? (sub.ended_at || sub.canceled_at) : (sub.cancel_at || (sub.cancel_at_period_end ? periodEnd : null));
      var when = ends || periodEnd, renews = when ? new Date(when * 1000) : '';
      var cancels = ended ? 'ended' : (sub.cancel_at_period_end || sub.cancel_at) ? 'yes' : 'no';
      var s = subSess[sub.id], at = byKey[sub.id];
      if (at == null && !s) {                                       // not in this sync's window: find its checkout by subscription id
        var one = stripeGet_(key, 'checkout/sessions?limit=1&subscription=' + encodeURIComponent(sub.id));
        if (one.code === 200 && (one.body.data || [])[0]) s = one.body.data[0];
      }
      if (at == null && s && byKey[s.id] != null && byKey[s.id] >= 0) at = byKey[s.id];   // a row an older sync keyed by its checkout session
      var d = (s && s.customer_details) || {}, cust = typeof sub.customer === 'string' ? sub.customer : (sub.customer || {}).id || '';
      if (at == null) {
        var note = '';
        if (!d.email && cust && custOk) {                           // no checkout (made in the Dashboard): the customer record
          var c = stripeGet_(key, 'customers/' + encodeURIComponent(cust));
          if (c.code === 200) d = {name: c.body.name, email: c.body.email, phone: c.body.phone};
          else if (c.code === 401 || c.code === 403) { custOk = false; log.push('Stripe: no name or email for ' + sub.id + ' without "Customers: Read" (optional)'); }
        }
        if (!d.email) note = 'NEEDS YOU: no email from Stripe for this subscription; fill in name and email, then clear this cell';
        add.push([new Date((sub.start_date || sub.created) * 1000), safe_(clean_(d.name, 120)), safe_(clean_(d.email, 254).toLowerCase()), safe_(clean_(d.phone, 20)),
          amount, String(sub.currency || price.currency || '').toUpperCase(), sub.id, (s && s.payment_link) || '', note, plan, '', cust, sub.status, renews, cancels]);
        byKey[sub.id] = -1;
      } else if (at >= 0) {
        var r = rows[at], want = {};
        want[P.key] = sub.id; want[P.product] = plan; want[P.amount] = amount; want[P.status] = sub.status; want[P.renews] = renews; want[P.cancels] = cancels;
        if (!r[P.customer] && cust) want[P.customer] = cust;
        if (!plain_(r[P.phone]) && d.phone) want[P.phone] = safe_(clean_(d.phone, 20));
        if (!r[P.email] && d.email) { want[P.email] = safe_(clean_(d.email, 254).toLowerCase()); if (!r[P.name] && d.name) want[P.name] = safe_(clean_(d.name, 120)); }
        Object.keys(want).forEach(function (c) { if (!sameCell_(r[c], want[c])) upd.push({row: at + 2, col: +c, from: r[c], to: want[c], sub: sub.id}); });
        byKey[sub.id] = at;
      }
      if (s && s.created > newest) newest = s.created;
    });
  }

  // 2b. a Paid row with no phone gets the phone on the Waitlist row with the same email (a phone in D never changes)
  var wlPhone = waitPhones_(ss);
  add.forEach(function (r) { var ph = wlPhone[plain_(r[P.email]).toLowerCase()]; if (!plain_(r[P.phone]) && ph) r[P.phone] = safe_(ph); });
  rows.forEach(function (r, i) {
    var ph = wlPhone[plain_(r[P.email]).toLowerCase()];
    if (!plain_(r[P.phone]) && ph && !upd.some(function (u) { return u.row === i + 2 && u.col === P.phone; })) upd.push({row: i + 2, col: P.phone, from: r[P.phone], to: safe_(ph), sub: r[P.key]});
  });

  // 3. write (or, in a dry run, say what would be written)
  add.sort(function (a, b) { return a[0] - b[0]; });
  if (dry) {
    log.push(add.length ? 'Would add ' + add.length + ' row' + (add.length > 1 ? 's' : '') + ' at row ' + (last + 1) + ':' : 'Would add no rows.');
    add.forEach(function (r) {
      log.push('  ' + ymd_(r[P.paid_at]) + ' | ' + r[P.product] + ' | $' + r[P.amount] + ' ' + r[P.currency] + (r[P.status] ? ' | ' + r[P.status] + ' | ' + (r[P.cancels] === 'no' ? 'renews ' : 'ends ') + ymd_(r[P.renews]) + ' | cancels at period end: ' + r[P.cancels] : '') +
        ' | ' + mask_(plain_(r[P.email])) + ' | ' + maskName_(plain_(r[P.name])) + ' | ' + String(r[P.key]).slice(0, 8) + '...' + (r[P.delivered] ? ' | ' + r[P.delivered] : ''));
    });
    log.push(upd.length ? 'Would update ' + upd.length + ' cell' + (upd.length > 1 ? 's' : '') + ':' : 'Would update no cells.');
    upd.forEach(function (u) {
      var show = function (v) { return u.col === P.email ? mask_(plain_(v)) : u.col === P.name ? maskName_(plain_(v)) : u.col === P.phone ? maskPhone_(v) : ymd_(v); };
      log.push('  row ' + u.row + ' ' + PAID_HEAD[u.col] + ': ' + show(u.from) + ' -> ' + show(u.to));
    });
  } else {
    if (add.length) putRows_(sh, last + 1, subCols ? add : add.map(function (r) { return r.slice(0, 12); }));
    upd.forEach(function (u) { sh.getRange(u.row, u.col + 1).setValue(u.to); });
    if (add.length || upd.length) log.push('Paid: added ' + add.length + ' rows, updated ' + upd.length + ' cells');
  }
  if (add.length) markPaidOnWaitlist_(add, dry, log);
  if (newest > since) {
    if (dry) log.push('PAID_SINCE: would go from ' + since + ' to ' + (newest - 3600));
    else props.setProperty('PAID_SINCE', String(newest - 3600));   // an hour of overlap; duplicates are skipped by session or subscription id
  }
  if (dry) {                                                      // the emails a real sync would send: rows as they would be after it
    var after_ = rows.map(function (r) { return r.slice(); });
    upd.forEach(function (u) { after_[u.row - 2][u.col] = u.to; });
    deliverPending_(true, log, after_.concat(add));
  } else deliverPending_(false, log);
  if (subErr) problems.push(subErr);
  if (!subCols) problems.push('Paid M1:O11 holds something other than the old Sales box, so the subscription columns were not added (subscriptions were added the old way, one row per checkout); move it, then run syncPaid');
  if (problems.length) {
    if (dry) log.push('Would end with an error: ' + problems.join('; '));
    else throw new Error(problems.join('; ') + '. Everything else synced.');
  }
  return log.join('\n');
}

// a buyer who signed up on the page first: their Waitlist row says "paid" (one-time) or "paid $5/mo" (subscription)
function markPaidOnWaitlist_(add, dry, log) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(WAIT); if (!sh) return;
  var last = lastRow_(sh); if (last < 2) return;
  var emails = {};
  add.forEach(function (r) { var e = plain_(r[P.email]); if (e) emails[e] = isSubRow_(r) ? 'paid ' + (r[P.product] === LEGACY_SUB ? '$5/mo' : r[P.product]) : 'paid'; });
  var tiers = sh.getRange(2, 4, last - 1, 2).getValues(), n = 0;
  tiers.forEach(function (r) { var w = emails[plain_(r[0]).toLowerCase()]; if (w && r[1] !== w) { r[1] = w; n++; } });
  if (!n) return;
  if (dry) { log.push('Would mark ' + n + ' Waitlist row' + (n > 1 ? 's' : '') + ' as paid'); return; }
  sh.getRange(2, 4, last - 1, 2).setValues(tiers);
}

// run once: makes both tabs and checks Stripe every 10 minutes
function setup() {
  tab_(WAIT, WAIT_HEAD); tab_(PAID, PAID_HEAD);
  var ss = SpreadsheetApp.getActiveSpreadsheet(), s1 = ss.getSheetByName('Sheet1');
  if (s1 && s1.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(s1);
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'syncPaid') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('syncPaid').timeBased().everyMinutes(10).create();
}

// ======================================================================================================
// ---- Delivery: every new one-time sale gets its download by email, plus a GitHub invite if they gave a username;
// every new subscription gets the welcome email with its plan, price, renewal terms and cancel link ----
// Runs inside syncPaid (every 10 minutes). Buyers without GitHub still get everything: the download link
// always works, and they can reply with a username later.
//
// Script properties (Project Settings > Script properties). Brock sets these; nothing is emailed until he does:
//   KIT_DOWNLOAD, INVESTOR_DOWNLOAD : link to each product's download (e.g. a Google Drive zip shared "anyone with
//                                     the link"; upload a new version of the same file to ship an update, the link stays)
//   KIT_GUIDE, INVESTOR_GUIDE       : (optional) link to each install guide
//   KIT_REPO, INVESTOR_REPO         : (optional) owner/name of each private GitHub repo
//   GITHUB_TOKEN                    : (optional) fine-grained token with Administration read & write on those two repos only
//   MANAGE_LINK                     : the Stripe customer portal login (https://billing.stripe.com/p/login/...); needed for welcomes
//   TERMS_URL                       : the live Terms page
//   APP_URL                         : (optional) the hosted app; the welcome links it once set
//   DELIVER_SINCE                   : set by setupDelivery(); sales before it are never emailed
// The 'delivered' column says what happened. Anything that needs Brock's hand starts with NEEDS YOU, and he gets an email.
// ======================================================================================================
var PRODUCTS = {
  'Crawler Kit':      {key: 'KIT',      extra: ''},
  'Investor Edition': {key: 'INVESTOR', extra: 'Your 12 months of data updates start today.\n\n'}
};

// the GitHub username from the checkout's optional custom field, cleaned ("@name", "github.com/name" -> "name")
function githubField_(s) {
  var f = (s.custom_fields || []).filter(function (c) { return /github/i.test((c.key || '') + ' ' + ((c.label || {}).custom || '')); })[0];
  return f && f.text ? clean_(f.text.value, 100) : '';
}
function githubUser_(raw) {
  var u = String(raw || '').trim().replace(/^'/, '').replace(/^@/, '').replace(/^(https?:\/\/)?(www\.)?github\.com\//i, '').split(/[\/?#]/)[0];
  return /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(u) ? u : '';
}

// invite a username to a repo (read-only). Returns 'invited', 'already has access', or an error starting with 'failed'
function inviteGithub_(repo, user) {
  var token = PropertiesService.getScriptProperties().getProperty('GITHUB_TOKEN');
  if (!token || !repo) return 'failed: GitHub token or repo not set';
  var res = UrlFetchApp.fetch('https://api.github.com/repos/' + repo + '/collaborators/' + encodeURIComponent(user), {
    method: 'put', contentType: 'application/json', payload: JSON.stringify({permission: 'pull'}), muteHttpExceptions: true,
    headers: {Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28'}});
  var code = res.getResponseCode();
  if (code === 201) return 'invited';
  if (code === 204) return 'already has access';
  return 'failed: GitHub ' + code + (code === 404 ? ' (no such user, or the token cannot see the repo)' : '') + ' ' + res.getContentText().slice(0, 120);
}

function deliveryEmail_(product, name, links, gh) {
  var first = String(name || '').split(' ')[0] || 'there';
  var body = 'Hi ' + first + ',\n\nThanks for buying the ' + product + '. Here is everything:\n\n' +
    'Download: ' + links.download + '\n' +
    (links.guide ? 'Install guide: ' + links.guide + '\n' : '') + '\n';
  if (gh.status === 'invited' || gh.status === 'already has access') {
    body += 'GitHub: I invited @' + gh.user + ' to the private repo. Accept it here: https://github.com/' + links.repo + '/invitations\n' +
      'Updates land there first; a "git pull" gets you the newest version.\n\n';
  } else if (gh.user || gh.raw) {
    body += 'GitHub: I could not add "' + (gh.user || gh.raw) + '" automatically. Reply with your exact GitHub username and I will add you by hand. ' +
      'You do not need GitHub: the download link above always has the latest version.\n\n';
  } else {
    body += 'Updates: the download link above always has the latest version. Want updates through GitHub too? Reply with your GitHub username and I will add you.\n\n';
  }
  return body + PRODUCTS[product].extra + 'Stuck on install or have a question? Just reply to this email.\n\nBrock\nBMG Capital';
}

// dry: log what would be emailed instead of emailing (rows: the Paid rows as they would be after the sync)
function deliverPending_(dry, log, rows) {
  var props = PropertiesService.getScriptProperties(), since = +(props.getProperty('DELIVER_SINCE') || 0);
  if (!since) { if (dry) log.push('Emails: delivery is off (setupDelivery has not run), nothing would be sent'); return; }
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PAID); if (!sh && !dry) return;
  if (!rows) {
    var last = lastRow_(sh); if (last < 2) return;
    var w = sh.getRange(1, 13).getValue() === PAID_HEAD[12] ? PAID_HEAD.length : 12;   // M:O only once they hold the subscription columns
    rows = sh.getRange(2, 1, last - 1, w).getValues();
    rows.forEach(function (r) { while (r.length < PAID_HEAD.length) r.push(''); });
  }
  var owner = Session.getEffectiveUser().getEmail(), sent = 0;
  for (var i = 0; i < rows.length && sent < 20; i++) {
    var r = rows[i];
    if (r[P.delivered] !== '' || !(r[P.paid_at] instanceof Date) || r[P.paid_at].getTime() / 1000 < since || !r[P.email]) continue;
    if (isSubRow_(r)) {
      if (r[P.status] !== '' && r[P.status] !== 'active' && r[P.status] !== 'trialing') continue;   // welcomed once it is active
      if (dry) { log.push('Would email a welcome to ' + mask_(plain_(r[P.email])) + ' (' + (r[P.product] === LEGACY_SUB ? '$5/mo' : r[P.product]) + ')'); sent++; continue; }
      welcomeSub_(sh.getRange(i + 2, P.delivered + 1), r, owner); sent++; continue;
    }
    var product = PRODUCTS[r[P.product]] ? r[P.product] : (+r[P.amount] >= 200 ? 'Investor Edition' : 'Crawler Kit'), k = PRODUCTS[product].key;
    if (dry) { log.push('Would email the ' + product + ' download to ' + mask_(plain_(r[P.email]))); sent++; continue; }
    var links = {download: props.getProperty(k + '_DOWNLOAD'), guide: props.getProperty(k + '_GUIDE'), repo: props.getProperty(k + '_REPO')};
    var cell = sh.getRange(i + 2, P.delivered + 1), stamp = Utilities.formatDate(new Date(), 'America/New_York', 'yyyy-MM-dd HH:mm');
    if (!links.download) {
      cell.setValue('NEEDS YOU: no ' + k + '_DOWNLOAD link set, nothing sent (' + stamp + ')');
      MailApp.sendEmail(owner, 'Crawler sale needs you: ' + product + ' for ' + plain_(r[P.email]), 'A ' + product + ' sale came in from ' + plain_(r[P.email]) + ' but ' + k + '_DOWNLOAD is not set in the Apps Script properties, so nothing was sent. Send it by hand, or set the link and clear the delivered cell to resend.');
      continue;
    }
    var raw = plain_(r[P.github]), user = githubUser_(raw), gh = {raw: raw, user: user, status: ''};
    if (user) gh.status = inviteGithub_(links.repo, user);
    MailApp.sendEmail({to: plain_(r[P.email]), subject: 'Your ' + product + ' is here', body: deliveryEmail_(product, plain_(r[P.name]), links, gh), name: 'Brock · BMG Capital', replyTo: owner});
    sent++;
    var note = 'emailed ' + stamp + (user ? '; GitHub @' + user + ': ' + gh.status : raw ? '; GitHub "' + raw + '" not a valid username' : '; no GitHub');
    var trouble = (user && /^failed/.test(gh.status)) || (raw && !user);
    cell.setValue((trouble ? 'NEEDS YOU: ' : '') + note);
    if (trouble) MailApp.sendEmail(owner, 'Crawler sale: add GitHub by hand for ' + plain_(r[P.email]), product + ' buyer ' + plain_(r[P.email]) + ' got the download email, but the GitHub invite did not go through: ' + note + '. They were asked to reply with their exact username.');
  }
  if (dry && !sent) log.push('Emails: none would be sent');
}

// ---- Subscribers: the confirmation email California's auto-renewal law asks for (the terms, the price, how to
// cancel), sent once per new subscription. It needs MANAGE_LINK in Script properties: the Stripe customer portal login
// link (https://billing.stripe.com/p/login/...). Without it nothing is sent and the row says NEEDS YOU.
// The app and Terms links: Script properties APP_URL and TERMS_URL when set, else the live ones (the app opened 2026-12-01).
var APP_URL_DEFAULT = 'https://crawlerapp.up.railway.app/app';
var TERMS_URL_DEFAULT = 'https://brock-gorzelanczyk.github.io/crawler/terms.html';
// What each plan includes, as the app's own config.js says it (crawler-app app/config.js PLANS); keep in step.
var PLAN_PERKS = {
  '$5':  ['25 Crawler reads a month', 'Up to 10 companies, every change with its page', 'A notification when your companies file'],
  '$15': ['50 Crawler reads a month', 'Unlimited companies, every change with its page', 'Instant alerts on every insider trade']
};
function welcomeLinks_() {
  var props = PropertiesService.getScriptProperties();
  return {app: props.getProperty('APP_URL') || APP_URL_DEFAULT, terms: props.getProperty('TERMS_URL') || TERMS_URL_DEFAULT};
}
function welcomeEmail_(name, plan, amount, manage) {
  var first = String(name || '').split(' ')[0] || 'there', L = welcomeLinks_();
  var yearly = /\/yr$/.test(plan), money = '$' + (amount % 1 ? (+amount).toFixed(2) : String(amount)), per = yearly ? 'year' : 'month';
  return 'Hi ' + first + ',\n\nThanks for subscribing to the Crawler. Your plan is on.\n\n' +
    'Open the app: ' + L.app + '\nSign in with this email address. On iPhone, add it to your Home Screen from the Share menu.\n\n' +
    'Your plan: the ' + money + ' plan, ' + money + ' a ' + per + ', renews ' + (yearly ? 'yearly' : 'monthly') + ' until you cancel.' +
    (money === '$5' && !yearly ? ' That\'s the founding price: it stays $5 a month for as long as you stay subscribed.' : '') + '\n' +
    'Cancel anytime online in one click: ' + manage + '\n' +
    'If you cancel, you keep your plan through the ' + per + ' you paid for. No partial refunds. Billing problem? Just reply.\n\n' +
    'Terms: ' + L.terms + '\n\n' +
    'Not investment advice. Facts from SEC filings, with the page.\n\nBrock\nBMG Capital';
}
// The same email as HTML (mock-up Brock approved 2026-12-01: social/app-mockups/2026-12-01/email/welcome-email-new.html).
// Every link is a real <a href> to the site, so Gmail opens it directly. No images: the logo is drawn in text.
function welcomeHtml_(name, plan, amount, manage) {
  var e = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]; }); };
  var first = String(name || '').split(' ')[0] || 'there', L = welcomeLinks_();
  var yearly = /\/yr$/.test(plan), money = '$' + (amount % 1 ? (+amount).toFixed(2) : String(amount)), per = yearly ? 'year' : 'month';
  var founding = money === '$5' && !yearly, perks = PLAN_PERKS[money] || [];
  var F = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;";
  var row = function (inner, pad) { return '<tr><td style="padding:' + pad + ';">' + inner + '</td></tr>'; };
  return '<div style="margin:0;padding:24px 12px;background:#f4f4f6;' + F + 'color:#111;">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:14px;border:1px solid #e6e6ea;">' +
    row('<span style="display:inline-block;width:12px;height:12px;border-radius:6px;background:#ff2d87;vertical-align:middle;"></span>' +
        '<span style="font-size:20px;font-weight:700;vertical-align:middle;padding-left:8px;">Crawler</span>', '28px 32px 8px 32px') +
    row('<div style="font-size:26px;line-height:32px;font-weight:700;">You\'re in, ' + e(first) + '.</div>' +
        '<div style="font-size:16px;line-height:24px;color:#555;padding-top:8px;">Thanks for subscribing. Your plan is on, and it\'s waiting in the app.</div>', '16px 32px 0 32px') +
    row('<a href="' + e(L.app) + '" style="display:inline-block;background:#111;color:#ffffff;text-decoration:none;font-size:16px;font-weight:600;padding:14px 26px;border-radius:10px;">Open the Crawler &rarr;</a>' +
        '<div style="font-size:14px;line-height:20px;color:#777;padding-top:10px;">Sign in with this email address. On iPhone, add it to your Home Screen from the Share menu.</div>', '24px 32px 8px 32px') +
    row('<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fafafa;border:1px solid #ececf0;border-radius:12px;"><tr><td style="padding:18px 20px;">' +
        '<div style="font-size:13px;font-weight:600;letter-spacing:0.6px;text-transform:uppercase;color:#ff2d87;">Your plan</div>' +
        '<div style="font-size:22px;font-weight:700;padding-top:6px;">' + e(money) + ' a ' + per +
        (founding ? ' <span style="font-size:14px;font-weight:600;color:#ff2d87;background:#ffe8f2;border-radius:6px;padding:3px 8px;">Founding price</span>' : '') + '</div>' +
        '<div style="font-size:15px;line-height:22px;color:#555;padding-top:8px;">' +
        (founding ? 'It stays $5 for as long as you stay subscribed. ' : '') + 'Renews ' + (yearly ? 'yearly' : 'monthly') + ' until you cancel.</div>' +
        perks.map(function (p) { return '<div style="font-size:15px;line-height:22px;color:#222;padding-top:6px;">&#10003;&nbsp; ' + e(p) + '</div>'; }).join('') +
        '</td></tr></table>', '20px 32px 0 32px') +
    row('Cancel anytime in one click: <a href="' + e(manage) + '" style="color:#111;">manage your plan</a>. If you cancel, you keep it through the ' + per +
        ' you paid for (no partial refunds). Billing question? Just reply to this email.', '22px 32px 0 32px;font-size:14px;line-height:21px;color:#666') +
    row('Brock<br><span style="color:#888;">BMG Capital</span>', '22px 32px 28px 32px;font-size:15px;line-height:22px') +
    row('Not investment advice. Facts from SEC filings, with the page. &middot; <a href="' + e(L.terms) + '" style="color:#999;">Terms</a>',
        '16px 32px;border-top:1px solid #ececf0;font-size:13px;line-height:19px;color:#999') +
    '</table></td></tr></table></div>';
}
function welcomeSub_(cell, r, owner) {
  var manage = PropertiesService.getScriptProperties().getProperty('MANAGE_LINK'), stamp = Utilities.formatDate(new Date(), 'America/New_York', 'yyyy-MM-dd HH:mm');
  var plan = r[P.product] === LEGACY_SUB ? '$5/mo' : r[P.product], email = plain_(r[P.email]);
  if (!manage) {
    cell.setValue('NEEDS YOU: no MANAGE_LINK set, welcome not sent (' + stamp + ')');
    MailApp.sendEmail(owner, 'New subscriber needs you: ' + email, 'A ' + plan + ' subscription came in from ' + email + ' but MANAGE_LINK (the Stripe customer portal link) is not set in the Apps Script properties, so no welcome email went out. Set it and clear the delivered cell to resend.');
    return;
  }
  var amount = +r[P.amount] || (/^\$(\d+(\.\d+)?)/.exec(plan) || [0, 0])[1];
  MailApp.sendEmail({to: email, subject: 'Welcome to the Crawler: your ' + plan.replace('/mo', ' a month').replace('/yr', ' a year') + ' plan', body: welcomeEmail_(plain_(r[P.name]), plan, +amount, manage), htmlBody: welcomeHtml_(plain_(r[P.name]), plan, +amount, manage), name: 'Brock · BMG Capital', replyTo: owner});
  cell.setValue('welcome emailed ' + stamp);
}

// run once to turn delivery on: only sales from now on are emailed (older ones are left for Brock)
function setupDelivery() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('DELIVER_SINCE')) props.setProperty('DELIVER_SINCE', String(Math.floor(Date.now() / 1000)));
  return 'delivery on for sales after ' + new Date(+props.getProperty('DELIVER_SINCE') * 1000);
}

// sends both delivery emails to Brock himself, as a buyer would see them (no GitHub invite, nothing written to the Sheet)
function deliveryTest() {
  var props = PropertiesService.getScriptProperties(), owner = Session.getEffectiveUser().getEmail();
  Object.keys(PRODUCTS).forEach(function (product) {
    var k = PRODUCTS[product].key;
    var links = {download: props.getProperty(k + '_DOWNLOAD') || '(' + k + '_DOWNLOAD not set yet)', guide: props.getProperty(k + '_GUIDE'), repo: props.getProperty(k + '_REPO') || 'owner/repo'};
    MailApp.sendEmail({to: owner, subject: '[TEST] Your ' + product + ' is here', body: deliveryEmail_(product, 'Brock Test', links, {raw: '', user: '', status: ''}), name: 'Brock · BMG Capital', replyTo: owner});
  });
  return 'sent 2 test emails to ' + owner;
}

// checks GITHUB_TOKEN can manage both product repos (needed to invite buyers). Changes nothing.
function githubTokenTest() {
  var props = PropertiesService.getScriptProperties(), token = props.getProperty('GITHUB_TOKEN'), out = [];
  ['KIT_REPO', 'INVESTOR_REPO'].forEach(function (k) {
    var repo = props.getProperty(k);
    var res = UrlFetchApp.fetch('https://api.github.com/repos/' + repo, {muteHttpExceptions: true,
      headers: {Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28'}});
    var body = {}; try { body = JSON.parse(res.getContentText()); } catch (e) {}
    out.push(k + ' ' + repo + ': HTTP ' + res.getResponseCode() + (body.permissions ? ', admin=' + body.permissions.admin + ', private=' + body.private : ' ' + (body.message || '')));
  });
  Logger.log(out.join('\n'));
  return out.join('\n');
}
