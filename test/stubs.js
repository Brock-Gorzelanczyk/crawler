// Shared by the page tests. One browser context with Google and Stripe stubbed, so a test never writes to the live
// Sheet, never counts a visit there and never opens a real checkout. app.js is served with ENDPOINT swapped for a
// TEST address (plus any other swap a test asks for, e.g. APP_URL or STRIPE_LINK_15).
const pw = (() => { try { return require('playwright'); } catch (e) { return require(process.env.HOME + '/.npm/_npx/86170c4cd1c5da32/node_modules/playwright'); } })();
const fs = require('fs'), path = require('path');
const BASE = process.env.BASE || 'http://127.0.0.1:8765/';
const EP = 'https://script.google.com/macros/s/TEST/exec';
const ROOT = path.join(__dirname, '..');
const shipped = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const constant = (src, name) => (src.match(new RegExp(`const ${name} = "([^"]*)";`)) || [])[1];
const SHIPPED = {ENDPOINT: constant(shipped, 'ENDPOINT'), APP_URL: constant(shipped, 'APP_URL'), STRIPE_LINK_5: constant(shipped, 'STRIPE_LINK_5'),
  STRIPE_LINK_15: constant(shipped, 'STRIPE_LINK_15'), MANAGE_LINK: constant(shipped, 'MANAGE_LINK'),
  CONTACT_EMAIL: constant(fs.readFileSync(path.join(ROOT, 'site.js'), 'utf8'), 'CONTACT_EMAIL')};
const swapConst = (name, value) => t => t.replace(new RegExp(`const ${name} = "[^"]*";`), `const ${name} = "${value}";`);

async function setup(b, ctxOpts, swap) {
  const ctx = await b.newContext(ctxOpts || {});
  const s = {ctx, posts: [], evs: [], errs: [], stripe: [], portal: [], app: [], google: []};
  await ctx.route(/^https:\/\/script\.google(usercontent)?\.com\//, r => {
    const u = r.request().url();
    if (u === EP) { const d = Object.fromEntries(new URLSearchParams(r.request().postData() || '')); (d.ev ? s.evs : s.posts).push(d); }
    else s.google.push(u);   // anything else bound for the Sheet: stubbed too, and the tests fail on it
    r.fulfill({status: 200, contentType: 'application/json', body: '{"ok":true}'});
  });
  await ctx.route(new RegExp('^' + BASE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + 'app\\.js'), async r => {
    const res = await r.fetch(); let t = await res.text();
    t = swapConst('ENDPOINT', EP)(t); if (swap) t = swap(t);
    r.fulfill({response: res, body: t});
  });
  await ctx.route(/^https:\/\/buy\.stripe\.com\//, r => { s.stripe.push(r.request().url()); r.fulfill({status: 200, contentType: 'text/html', body: '<title>stripe stub</title><h1>stripe stub</h1>'}); });
  await ctx.route(/^https:\/\/billing\.stripe\.com\//, r => { s.portal.push(r.request().url()); r.fulfill({status: 200, contentType: 'text/html', body: '<title>portal stub</title><h1>portal stub</h1>'}); });
  await ctx.route(/^https:\/\/app\.example\.test\//, r => { s.app.push(r.request().url()); r.fulfill({status: 200, contentType: 'text/html', body: '<title>app stub</title><h1>app stub</h1>'}); });
  const p = await ctx.newPage();
  p.on('pageerror', e => s.errs.push(String(e)));
  p.on('console', m => { if (m.type() === 'error' && !/fonts\.g|net::ERR/.test(m.text())) s.errs.push('console: ' + m.text()); });
  s.p = p;
  return s;
}
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; return c; };
const done = () => { console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0); };
module.exports = {pw, BASE, EP, ROOT, SHIPPED, swapConst, setup, ok, done};
