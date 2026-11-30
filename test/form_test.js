// End-to-end check of the founding-member page in Chromium, with the sign-up endpoint and Stripe stubbed.
//   python3 -m http.server 8765 --bind 127.0.0.1 (in the waitlist folder), then: node test/form_test.js
const { chromium } = (() => { try { return require('playwright'); } catch (e) {
  return require(process.env.HOME + '/.npm/_npx/86170c4cd1c5da32/node_modules/playwright'); } })();
const BASE = process.env.BASE || 'http://127.0.0.1:8765/';
const EP = 'https://script.google.com/macros/s/TEST/exec', STRIPE = 'https://buy.stripe.com/test_123', FOUNDING = 'https://buy.stripe.com/test_founding';
const PORTAL = 'https://billing.stripe.com/p/login/test_portal';
const RENEW = '$5/month, renews monthly until you cancel. Cancel anytime online in one click.';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const noSide = p => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

async function setup(b, vp, swap) {
  const ctx = await b.newContext({viewport: vp});
  const posts = [], evs = [], errs = [], hits = [];
  await ctx.route(BASE + 'app.js*', async r => { const res = await r.fetch(); let t = await res.text();
    t = t.replace(/const ENDPOINT = "[^"]*";/, `const ENDPOINT = "${EP}";`).replace(/const STRIPE_LINK = "[^"]*";/, `const STRIPE_LINK = "${STRIPE}";`);
    if (swap) t = swap(t);
    r.fulfill({response: res, body: t}); });
  await ctx.route(EP, r => { const d = Object.fromEntries(new URLSearchParams(r.request().postData())); (d.ev ? evs : posts).push(d); r.fulfill({status: 200, body: '{"ok":true}'}); });
  await ctx.route('https://buy.stripe.com/**', r => { hits.push(r.request().url()); r.fulfill({status: 200, contentType: 'text/html', body: '<h1>stripe stub</h1>'}); });
  const p = await ctx.newPage();
  p.on('pageerror', e => errs.push(String(e)));
  p.on('console', m => { if (m.type() === 'error' && !/fonts.g/.test(m.text())) errs.push('console: ' + m.text()); });
  return {ctx, p, posts, evs, errs, hits};
}

(async () => {
  const b = await chromium.launch();
  // the shipped settings: Brock's real $5/mo Payment Link and customer portal link
  const shipped = await (await fetch(BASE + 'app.js')).text();
  ok(/const FOUNDING_LINK = "https:\/\/buy\.stripe\.com\/[A-Za-z0-9_]+";/.test(shipped) && /const MANAGE_LINK = "https:\/\/billing\.stripe\.com\/p\/login\/[A-Za-z0-9_]+";/.test(shipped), 'app.js ships a real founding Payment Link and portal link');
  const terms = await (await fetch(BASE + 'terms.html')).text();
  ok(terms.includes(shipped.match(/const MANAGE_LINK = "([^"]+)"/)[1]) && terms.includes('Manage or cancel your subscription') && terms.includes('you keep access through the month you paid for'), 'Terms link the same portal and say access lasts through the paid month');
  // the first pass runs with both links blanked, to check the "not live yet" path still works if a link is ever removed
  const blank = t => t.replace(/const FOUNDING_LINK = "[^"]*";/, 'const FOUNDING_LINK = "PASTE_HERE";').replace(/const MANAGE_LINK = "[^"]*";/, 'const MANAGE_LINK = "PASTE_HERE";');
  for (const vp of [{width: 375, height: 812, name: 'phone'}, {width: 1280, height: 860, name: 'desktop'}]) {
    const {ctx, p, posts, evs, errs, hits} = await setup(b, vp, blank);
    await p.goto(BASE + 'index.html?src=tiktok');
    ok(await noSide(p), `${vp.name}: no sideways scroll`);
    const text = await p.evaluate(() => document.body.innerText);

    // the offer and the required words
    ok(/Every week: what changed in your stocks' SEC filings, with the page\./.test(await p.textContent('h1')) && /See why your stock moved, with the receipts\./.test(await p.textContent('.lede')), `${vp.name}: What changed is the headline, why it moved is the second line`);
    ok(/Every week: what changed/.test(await p.textContent('.plan.sub .pline')) && /Follow the Money, free/.test(await p.textContent('.plan.free')), `${vp.name}: founding card leads with What changed, Follow the Money in the free tier`);
    ok(/Not investment advice\. Facts from SEC filings, with the page\./.test(text), `${vp.name}: not-advice line on the page`);
    ok(/18\+ only/.test(text) && /I'm 18 or older/.test(text), `${vp.name}: 18+ shown`);
    ok(await p.isVisible('.plan.sub') && /\$5/.test(await p.textContent('.plan.sub .price')) && /Price locked/i.test(await p.textContent('.plan.sub')) && /the app when it opens/i.test(await p.textContent('.plan.sub')), `${vp.name}: founding card at $5 a month, price locked, app when it opens`);
    ok((await p.textContent('.plan.sub .renew')).includes(RENEW) && await p.isVisible('.plan.sub .renew a[href="terms.html"]'), `${vp.name}: renewal terms and Terms link under the plan button`);
    ok(!/\$50|\$249|\$10 a month|Crawler Kit|Investor Edition|final sale|all sales are final/i.test(text), `${vp.name}: old kit, brief and final-sale wording gone`);
    ok(!/congress/i.test(text), `${vp.name}: no Congress trades promised`);
    ok(!/McDonald|Costco|Amazon|\bGATX\b|\bORCL\b|\bCOIN\b|\bTRN\b/.test(text), `${vp.name}: no excluded or held names`);
    ok(/cancel anytime/i.test(await p.textContent('footer .policy')) && /no partial refunds/i.test(await p.textContent('footer .policy')) && await p.isVisible('footer a[href="terms.html#contact"]'), `${vp.name}: footer subscription policy`);
    ok(await p.isHidden('#manage'), `${vp.name}: manage link hidden until the portal link is set`);
    const rows = await p.$$eval('.vs tbody tr', trs => trs.map(tr => [...tr.children].map(c => c.textContent.trim()).join('|')));
    ok(rows.join(';') === 'What changed, every week|–|✓;Follow the Money|Last 3 months|All time;Stocks you follow|2|Unlimited;Crawler reads a month|3|100;Weekly digest|✓|✓;Push alerts|–|✓;Promises|–|✓;Export for your AI|–|✓', `${vp.name}: Free vs Paid table ${JSON.stringify(rows)}`);
    // the app screens load
    await p.locator('#app').scrollIntoViewIfNeeded();
    await p.waitForFunction(() => [...document.querySelectorAll('#app img')].every(i => i.complete), null, {timeout: 10000}).catch(() => {});
    ok(await p.$$eval('#app img', is => is.length === 4 && is.every(i => i.complete && i.naturalWidth === 600)), `${vp.name}: four app screens loaded`);
    const shown = () => p.$$eval('#app .shot', s => s.filter(x => x.offsetParent).map(x => x.className.split(' ')[1]).join());
    if (vp.width < 640) {
      ok(await shown() === 'p,p' && await p.$eval('#app .shot.p', s => s.getBoundingClientRect().width) > 330, `${vp.name}: one screen at a time, full width, Paid first`);
      await p.click('#app .pair:first-child .seg button.f');
      ok(await shown() === 'f,p', `${vp.name}: the Free switch shows the Free screen`);
    } else ok(await shown() === 'f,p,f,p', `${vp.name}: Free and Paid side by side`);

    // the form: founding is the default, with the renewal terms right above the button
    ok(await p.isChecked('input[value=sub]') && /Save my founding spot · \$5\/mo/.test(await p.textContent('#go')), `${vp.name}: founding picked by default, placeholder button`);
    ok(await p.isVisible('#terms-sub') && (await p.textContent('#terms-sub')).includes(RENEW) && await p.isVisible('#terms-sub a[href="terms.html"]'), `${vp.name}: renewal terms next to the subscribe button`);
    ok(/auto-renewal/.test(await p.textContent('#age-text')), `${vp.name}: 18+ box names the auto-renewal`);
    await p.locator('#join').screenshot({path: `test/shot-${vp.name}-founding.png`});

    // bad input stays on the page and sends nothing
    await p.fill('#email', 'nope'); await p.fill('#stocks', 'NVDA, not a ticker!'); await p.fill('#phone', '123'); await p.click('#go');
    ok(posts.length === 0 && /valid email/.test(await p.textContent('#email-hint')) && /tickers/.test(await p.textContent('#stocks-hint')) && /10-digit/.test(await p.textContent('#phone-hint')), `${vp.name}: bad email, tickers and phone blocked`);
    await p.fill('#email', 'Sub.Scriber@Example.com'); await p.fill('#stocks', ''); await p.fill('#phone', '');
    await p.check('#age'); await p.check('#consent'); await p.click('#go');
    ok(posts.length === 0 && /at least one stock/.test(await p.textContent('#stocks-hint')), `${vp.name}: founding needs a stock`);
    await p.fill('#stocks', 'nvda, $aapl msft brk.b'); await p.uncheck('#age'); await p.click('#go');
    ok(posts.length === 0 && /18\+/.test(await p.textContent('#formerr')), `${vp.name}: 18+ box required`);

    // founding, before the Stripe link is pasted: the spot is saved, nobody goes to checkout, nobody is charged
    await p.check('#age'); const url0 = p.url(); await p.click('#go'); await p.waitForTimeout(800);
    const f = posts[0] || {};
    ok(f.tier === 'founding_sub_interest' && f.email === 'sub.scriber@example.com' && f.phone === '' && f.stocks === 'NVDA AAPL MSFT BRK.B' && f.age === '18+' && f.source === 'tiktok', `${vp.name}: founding interest row ${JSON.stringify({tier: f.tier, phone: f.phone, stocks: f.stocks})}`);
    ok((f.consent_text || '').includes(RENEW) && /STOP/.test(f.consent_text), `${vp.name}: the renewal terms they agreed to are saved with the row`);
    ok(hits.length === 0 && p.url() === url0, `${vp.name}: placeholder link opens no checkout`);
    ok(await p.isVisible('#done') && /founding spot is saved/.test(await p.textContent('#done-h')) && /not been charged/.test(await p.textContent('#done-p')), `${vp.name}: "spot saved, not charged" shown`);

    // the free waitlist card: stocks optional, phone formatted, no renewal terms
    await p.goto(BASE + 'index.html?src=tiktok');
    await p.click('.plan.free .pbtn'); await p.waitForTimeout(700);
    ok(await p.isChecked('input[value=waitlist]') && await p.textContent('#go') === 'Join the waitlist' && !(await p.isVisible('#terms-sub')) && !/auto-renewal/.test(await p.textContent('#age-text')), `${vp.name}: waitlist card picks the free plan, no renewal terms`);
    await p.fill('#email', 'free@example.com'); await p.fill('#phone', '3125550188');
    ok(await p.inputValue('#phone') === '(312) 555-0188', `${vp.name}: phone formats as typed`);
    await p.check('#age');
    await p.check('input[value=sub]');
    ok(!(await p.isChecked('#age')), `${vp.name}: switching to the subscription unticks the 18+ box (renewal consent is its own tick)`);
    await p.check('input[value=waitlist]'); await p.check('#age'); await p.click('#go');
    ok(posts.length === 1 && /emails/.test(await p.textContent('#formerr')), `${vp.name}: email consent required`);
    await p.check('#consent'); await p.click('#go'); await p.waitForTimeout(500);
    const w = posts[1] || {};
    ok(w.tier === 'waitlist' && w.phone === '+13125550188' && w.email === 'free@example.com' && w.stocks === '' && !/renews/.test(w.consent_text), `${vp.name}: waitlist row ${JSON.stringify({tier: w.tier, phone: w.phone})}`);
    ok(await p.isVisible('#done') && /on the list/.test(await p.textContent('#done-h')), `${vp.name}: thank-you shown`);

    // a bot that fills the hidden field is not saved
    await p.goto(BASE + 'index.html'); await p.evaluate(() => document.getElementById('company').value = 'spam');
    await p.fill('#email', 'bot@example.com'); await p.fill('#stocks', 'NVDA'); await p.check('#age'); await p.check('#consent'); await p.click('#go'); await p.waitForTimeout(300);
    ok(posts.length === 2, `${vp.name}: honeypot not saved`);

    ok(await p.evaluate(() => !/—/.test(document.body.innerText)), `${vp.name}: no em dashes in page copy`);
    const names = evs.map(e => e.ev);
    ok(names.includes('visit') && names.includes('join') && names.includes('checkout'), `${vp.name}: page counts sent ${JSON.stringify(names)}`);
    ok(evs.every(e => Object.keys(e).sort().join() === 'ev,source'), `${vp.name}: counts carry only the event and source`);
    ok(errs.length === 0, `${vp.name}: page errors ${JSON.stringify(errs)}`);
    await ctx.close();

    // once the real links are pasted: founding opens Stripe, the manage link shows, and the old STRIPE_LINK logic still works
    const L = await setup(b, vp, t => t.replace(/const FOUNDING_LINK = "[^"]*";/, `const FOUNDING_LINK = "${FOUNDING}";`).replace(/const MANAGE_LINK = "[^"]*";/, `const MANAGE_LINK = "${PORTAL}";`));
    await L.p.goto(BASE + 'index.html?src=tiktok');
    ok(/Continue to payment · \$5\/mo/.test(await L.p.textContent('#go')), `${vp.name}: live link shows the payment button`);
    ok(await L.p.isVisible('#manage') && await L.p.getAttribute('#manage', 'href') === PORTAL, `${vp.name}: "Manage or cancel" links to the Stripe portal`);
    await L.p.fill('#email', 'paid@example.com'); await L.p.fill('#stocks', 'NVDA'); await L.p.check('#age'); await L.p.check('#consent');
    await L.p.click('#go'); await L.p.waitForTimeout(800);
    ok((L.posts[0] || {}).tier === 'founding_sub_checkout_started' && L.hits[0] === FOUNDING && L.evs.some(e => e.ev === 'checkout'), `${vp.name}: founding saves the row, then opens Stripe with nothing in the address: ${L.hits[0]}`);
    await L.p.goto(BASE + 'index.html');
    await L.p.evaluate(() => { const l = document.createElement('label'); l.className = 'opt'; l.innerHTML = '<input type="radio" name="tier" value="founding"><div><b>Kit</b></div>'; document.querySelector('.opts').append(l); });
    await L.p.check('input[value=founding]');
    ok(/Continue to payment · \$50/.test(await L.p.textContent('#go')), `${vp.name}: old STRIPE_LINK plan still draws its button`);
    await L.p.fill('#email', 'kit@example.com'); await L.p.fill('#stocks', 'AAPL'); await L.p.check('#age'); await L.p.check('#consent');
    await L.p.click('#go'); await L.p.waitForTimeout(800);
    ok((L.posts[1] || {}).tier === 'founding_checkout_started' && L.hits[1] === STRIPE, `${vp.name}: old STRIPE_LINK plan still saves and opens its checkout`);
    ok(L.errs.length === 0, `${vp.name}: page errors with live links ${JSON.stringify(L.errs)}`);
    await L.ctx.close();

    // Terms and privacy
    const c3 = await b.newContext({viewport: vp}), q = await c3.newPage(); const qerr = []; q.on('pageerror', e => qerr.push(String(e)));
    await q.goto(BASE + 'index.html?preview=1');   // the page exactly as shipped (preview: never writes or opens Stripe)
    ok(/Continue to payment · \$5\/mo/.test(await q.textContent('#go')) && await q.isVisible('#manage') && await q.textContent('#manage') === 'Manage or cancel your subscription', `${vp.name}: shipped page shows the payment button and the manage link`);
    await q.goto(BASE + 'terms.html');
    const tt = await q.evaluate(() => document.body.innerText);
    ok(await noSide(q) && /^Draft, to be reviewed by a lawyer before launch\./m.test(tt) && tt.includes(RENEW) && /18 or older/.test(tt) && /not read yet/.test(tt) && /United States/.test(tt) && /30 days/.test(tt) && /partial refunds/i.test(tt) && /impersonal/.test(tt), `${vp.name}: terms page complete, no sideways scroll`);
    ok(await q.evaluate(() => ['service', 'advice', 'billing', 'age', 'use', 'accuracy', 'liability', 'law', 'contact'].every(id => document.getElementById(id))), `${vp.name}: terms sections`);
    await q.goto(BASE + 'privacy.html');
    const pt = await q.evaluate(() => document.body.innerText);
    ok(await noSide(q) && /Stripe customer ID/.test(pt) && /card details stay with Stripe/i.test(pt) && /never sell/i.test(pt) && /unsubscribe/i.test(pt) && /Deleting your data/.test(pt) && /watchlist/i.test(pt) && /phone number, only if you give one/i.test(pt), `${vp.name}: privacy notice covers the subscription`);
    ok(!/Crawler Kit|Investor Edition|GitHub/.test(pt) && qerr.length === 0, `${vp.name}: privacy has no kit leftovers, no errors`);
    await c3.close();
  }
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
})();
