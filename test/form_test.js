// End-to-end check of the landing page in Chromium at phone (375 and 390 px) and desktop (1280 px) widths: the first
// screen, sizes and tap targets, the plans against the app's own config.js, the waitlist form, the page counts, and the
// Terms and privacy pages. Google and Stripe are stubbed (test/stubs.js): nothing reaches the live Sheet or Stripe.
//   python3 -m http.server 8765 --bind 127.0.0.1 (in this folder), then: node test/form_test.js
const fs = require('fs'), path = require('path'), vm = require('vm');
const {pw, BASE, ROOT, SHIPPED, setup, ok, done} = require('./stubs');

// The app's plans: run ~/bmg-capital-site/desk/watch/config.js in a sandbox and write out its rows for each plan.
function appPlans() {
  const f = process.env.APP_CONFIG || path.join(process.env.HOME, 'bmg-capital-site/desk/watch/config.js');
  if (!fs.existsSync(f)) return null;
  const win = {addEventListener() {}, dispatchEvent() {}};
  vm.runInNewContext(fs.readFileSync(f, 'utf8'), {window: win, document: {addEventListener() {}}, location: {search: '', pathname: '/', hash: ''},
    localStorage: {getItem: () => null, setItem() {}}, URLSearchParams, URL, history: {replaceState() {}}, CustomEvent: function () {}});
  const C = win.CRAWLER;
  return C.ORDER.map(id => ({id, name: C.PLANS[id].name, price: C.PLANS[id].price, rows: C.ROWS.map(([k, fn]) => [k, fn(C.PLANS[id])])}));
}
const noSide = p => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const VIEWS = [{name: 'phone-375', viewport: {width: 375, height: 812}, isMobile: true, hasTouch: true, deviceScaleFactor: 2},
  {name: 'phone-390', viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true, deviceScaleFactor: 2},
  {name: 'desktop-1280', viewport: {width: 1280, height: 860}}];

(async () => {
  const app = appPlans();
  if (!app) console.log('NOTE ~/bmg-capital-site/desk/watch/config.js not found: plan rows checked against the page copy only');
  // small images: every screen on the page is a compressed WebP or PNG under 100 KB (the clip is separate and lazy)
  const big = ['shot-home.webp', 'shot-what-changed.webp', 'shot-timeline.webp', 'shot-receipt.webp', 'app-icon.png'].filter(f => fs.statSync(path.join(ROOT, 'assets', f)).size > 100 * 1024);
  ok(!big.length, 'page screens are each under 100 KB ' + JSON.stringify(big));

  const b = await pw.chromium.launch();
  for (const v of VIEWS) {
    const {name} = v, {p, ctx, posts, evs, errs, google} = await setup(b, v);
    await p.goto(BASE + 'index.html?src=tiktok');
    await p.waitForTimeout(400);

    // ---- the first screen: one headline, one line, one button, a real screen ----
    ok(await p.textContent('h1') === 'See what changed in your stocks.', `${name}: headline`);
    ok(/reads each company's SEC filings for you/.test(await p.textContent('.lede')), `${name}: one line under it`);
    ok(await p.locator('.hero .btn').count() === 1, `${name}: one button in the hero`);
    const fold = await p.evaluate(() => ['hero-h', 'hero-go'].map(id => Math.round(document.getElementById(id).getBoundingClientRect().bottom)));
    ok(fold.every(y => y > 0 && y < v.viewport.height), `${name}: headline and button on the first screen ${JSON.stringify(fold)}`);
    ok(await p.$eval('.hero img', i => i.complete && i.naturalWidth === 680 && i.getAttribute('loading') !== 'lazy'), `${name}: hero screen loads first (not lazy)`);
    if (v.isMobile) ok(await p.evaluate(() => document.querySelector('.hero img').getBoundingClientRect().top < innerHeight), `${name}: the phone screen starts on the first screen`);
    ok(await noSide(p), `${name}: no sideways scroll at the top`);

    // ---- every screen cites its filing and page ----
    const caps = await p.$$eval('figure figcaption', fs => fs.map(f => f.textContent));
    ok(caps.length === 4 && /p\. 41/.test(caps[0]) && /p\. 23/.test(caps[0]) && /7 items \(5 changes, 2 with no change\)/.test(caps[0]) && /p\. 41/.test(caps[1]) && /Form 4, Table I/.test(caps[2]) && /Table I, p\. 1/.test(caps[3]), `${name}: each screen's caption cites its filings and pages`);
    ok(/Nvidia \(NVDA\) has What changed and the full timeline/.test(await p.textContent('#coverage')) && /New stocks are added every week/.test(await p.textContent('#coverage')), `${name}: coverage said plainly (NVDA today, more every week)`);

    // ---- images: sized, lazy below the hero ----
    const imgs = await p.$$eval('main img', is => is.map(i => ({src: i.getAttribute('src').split('?')[0], lazy: i.getAttribute('loading'), w: +i.getAttribute('width'), h: +i.getAttribute('height'), hero: !!i.closest('.hero')})));
    ok(imgs.length >= 5 && imgs.every(i => (i.hero ? i.lazy !== 'lazy' : i.lazy === 'lazy') && i.w > 0 && i.h > 0), `${name}: images below the hero lazy-load, all sized ${JSON.stringify(imgs.map(i => i.src + ':' + i.lazy))}`);

    // ---- the plans, row for row the same as the app ----
    const plans = await p.$$eval('#plan-cards .plan', cs => cs.map(c => ({id: c.id.replace('plan-', ''), name: c.querySelector('.pname').textContent, price: c.querySelector('.price b').textContent,
      rows: [...c.querySelectorAll('.rows li')].map(li => [li.querySelector('.k').textContent, li.querySelector('.v').textContent])})));
    ok(plans.map(x => x.id + ' ' + x.name + ' ' + x.price).join(' | ') === 'free Free $0 | p5 $5 plan $5 | p15 $15 plan $15', `${name}: three plans, Free, $5, $15`);
    const strip = r => r.map(([k, val]) => [k, val.replace(/ \(coming soon\)$/, '')]);
    if (app) ok(JSON.stringify(plans.map(x => ({id: x.id, name: x.name, price: x.price, rows: strip(x.rows)}))) === JSON.stringify(app), `${name}: plan rows match the app's config.js`);
    const alerts = plans.map(x => (x.rows.find(r => r[0] === 'Alerts') || [])[1]);
    ok(alerts[0] === 'None' && /\(coming soon\)$/.test(alerts[1]) && /\(coming soon\)$/.test(alerts[2]), `${name}: alerts marked coming soon ${JSON.stringify(alerts)}`);
    ok(await p.getAttribute('#plan-p5-go', 'href') === SHIPPED.STRIPE_LINK_5 && /renews monthly until you cancel/.test(await p.textContent('#plan-p5 .renew')), `${name}: $5 button goes to the $5 Stripe link, renewal terms under it`);
    ok(await p.getAttribute('#plan-p15-go', 'href') === SHIPPED.STRIPE_LINK_15 && /^\$15 a month, renews monthly until you cancel/.test(await p.textContent('#plan-p15 .renew')), `${name}: $15 button goes to the $15 Stripe link, renewal terms under it`);
    ok(/The app opens soon: we'll email you the link the day it does\.$/.test(await p.textContent('#plan-p5 .renew')) && /The app opens soon: we'll email you the link the day it does\.$/.test(await p.textContent('#plan-p15 .renew')), `${name}: until the app is hosted, both paid plans say the app link comes by email`);
    ok(await p.getAttribute('#plan-free-go', 'href') === '#waitlist', `${name}: Free goes to the waitlist until the app is hosted`);

    // ---- sizes: body text 16px+, nothing under 14px, tap targets 44px+ ----
    await p.evaluate(() => document.querySelectorAll('details').forEach(d => { d.open = true; }));
    await p.fill('#phone', '3125550188');   // shows the texts box too
    const small = await p.evaluate(() => {
      const out = [], vis = el => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
      const BODY = '.lede, .sub, .feat p:not(.num), .example, .extras li > div > span, .step p:not(.tip), .pline, .rows .v, .faq summary, .faq .a p, label, .check, input:not([type=checkbox]), .btn, footer .na, .cov';
      document.querySelectorAll(BODY).forEach(el => { if (!el.closest('.hp') && vis(el) && parseFloat(getComputedStyle(el).fontSize) < 16) out.push('body under 16px: ' + el.tagName + '.' + el.className + ' "' + el.textContent.trim().slice(0, 24) + '"'); });
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (w.nextNode()) { const n = w.currentNode, el = n.parentElement; if (!n.textContent.trim() || !el || el.closest('svg, noscript, script, style, .hp') || !vis(el)) continue;
        const f = parseFloat(getComputedStyle(el).fontSize); if (f < 14) out.push(`under 14px (${f}): ${el.tagName}.${el.className} "${n.textContent.trim().slice(0, 24)}"`); }
      return out;
    });
    ok(!small.length, `${name}: body text 16px or more, nothing under 14px ${JSON.stringify(small.slice(0, 6))}`);
    const tiny = await p.evaluate(() => {
      const out = [];
      document.querySelectorAll('a, button, summary, input, select, textarea').forEach(el => {
        if (el.closest('.hp')) return;
        const r = el.getBoundingClientRect(), cs = getComputedStyle(el); if (!r.width || !r.height || cs.visibility === 'hidden') return;
        if (el.tagName === 'A' && cs.display === 'inline') return;          // a link inside a sentence (WCAG 2.5.8 inline exception)
        let h = r.height, w = r.width;
        if (el.type === 'checkbox') { const l = el.closest('label').getBoundingClientRect(); h = l.height; w = l.width; }   // the whole label is the target
        if (h < 44 || w < 44) out.push(`${el.tagName}#${el.id}.${el.className} ${Math.round(w)}x${Math.round(h)}`);
      });
      return out;
    });
    ok(!tiny.length, `${name}: tap targets 44px or more ${JSON.stringify(tiny)}`);
    await p.goto(BASE + 'index.html?src=tiktok');

    // ---- scroll the whole page: lazy images load, still no sideways scroll; the pinned button on phones ----
    if (v.isMobile) ok(await p.$eval('#cta', c => c.classList.contains('off')), `${name}: pinned "See plans" hidden on the first screen`);
    await p.evaluate(() => scrollTo(0, document.getElementById('how').offsetTop + 300)); await p.waitForTimeout(500);
    if (v.isMobile) ok(!(await p.$eval('#cta', c => c.classList.contains('off'))) && await p.getAttribute('#cta', 'href') === '#plans', `${name}: pinned "See plans" shows once the hero button is gone`);
    const H = await p.evaluate(() => document.documentElement.scrollHeight);
    for (let y = 0; y < H; y += 600) { await p.evaluate(y => scrollTo(0, y), y); await p.waitForTimeout(60); }
    await p.waitForTimeout(500);
    ok(await noSide(p), `${name}: no sideways scroll anywhere down the page`);
    ok(await p.$$eval('main img.clip, .feat img, .hero img', is => is.every(i => i.complete && i.naturalWidth > 0)), `${name}: every screen loaded after scrolling`);
    await p.evaluate(() => document.getElementById('plan-cards').scrollIntoView()); await p.waitForTimeout(900);
    if (v.isMobile) ok(await p.$eval('#cta', c => c.classList.contains('off')), `${name}: pinned button gets out of the way at the plans`);
    ok(evs.some(e => e.ev === 'form'), `${name}: "reached the form" counted once the plans were on screen`);

    // ---- copy rules ----
    const text = await p.evaluate(() => document.body.innerText);
    ok(!/\u2014/.test(text), `${name}: no em dashes`);
    ok(!/McDonald|Costco|Amazon|\bGATX\b|\bORCL\b|\bCOIN\b|\bTRN\b/.test(text), `${name}: no excluded or held names`);
    ok(!/\b(you should (buy|sell)|buy now|sell now|strong buy|price target of|undervalued|overvalued|top pick|guaranteed)\b/i.test(text), `${name}: no buy or sell calls`);
    ok(/Not investment advice\. Facts from SEC filings, with the page\./.test(text) && /18\+ only/.test(text) && /Brock's own app/.test(text), `${name}: footer says not advice, 18+, and that it's Brock's own app`);
    ok(!/weekly email|push alert|\$50\b|\$249|Investor Edition|Crawler Kit/i.test(text), `${name}: nothing promised that isn't built, no old products`);
    ok(/What is an SEC filing\?/.test(text) && /What is a Form 4\?/.test(text) && /Is this investment advice\?/.test(text) && /Can I cancel anytime\?/.test(text) && /What happens after I pay\?/.test(text), `${name}: FAQ has the five questions`);

    // ---- the waitlist form ----
    await p.goto(BASE + 'index.html?src=tiktok');
    await p.fill('#email', 'nope'); await p.click('#go');
    ok(posts.length === 0 && /valid email/.test(await p.textContent('#email-hint')), `${name}: bad email blocked`);
    await p.fill('#email', 'Free.Person@Example.com'); await p.click('#go');
    ok(posts.length === 0 && /18 or older/.test(await p.textContent('#formerr')), `${name}: the 18+ / Terms / email box is required`);
    await p.click('#more summary'); await p.fill('#stocks', 'NVDA, not a ticker!'); await p.fill('#phone', '123'); await p.check('#agree'); await p.click('#go');
    ok(posts.length === 0 && /tickers/.test(await p.textContent('#stocks-hint')) && /10-digit/.test(await p.textContent('#phone-hint')), `${name}: bad tickers and phone blocked`);
    await p.fill('#stocks', ''); await p.fill('#phone', '');
    ok(await p.isHidden('#sms-row'), `${name}: no texts box without a phone`);
    await p.click('#go'); await p.waitForTimeout(500);
    const a = posts[0] || {};
    ok(a.tier === 'waitlist' && a.email === 'free.person@example.com' && a.phone === '' && a.stocks === '' && a.consent === 'yes' && a.age === '18+' && a.source === 'tiktok', `${name}: email-only sign-up saved ${JSON.stringify({tier: a.tier, phone: a.phone, src: a.source})}`);
    ok(/^I'm 18 or older, I agree to the Terms, and BMG Capital can email me about the Crawler/.test(a.consent_text || '') && !/\|/.test(a.consent_text), `${name}: the box they ticked is saved word for word`);
    ok(await p.isVisible('#done') && /on the list/.test(await p.textContent('#done-h')) && /day the app opens/.test(await p.textContent('#done-p')), `${name}: thank-you shown`);

    await p.goto(BASE + 'index.html?src=tiktok');
    await p.fill('#email', 'texts@example.com'); await p.click('#more summary'); await p.fill('#stocks', 'nvda, $aapl brk.b'); await p.fill('#phone', '3125550188');
    ok(await p.inputValue('#phone') === '(312) 555-0188' && await p.isVisible('#sms-row'), `${name}: phone formats as typed and the texts box appears`);
    await p.check('#agree'); await p.click('#go');
    ok(posts.length === 1 && /texts/.test(await p.textContent('#formerr')), `${name}: a phone needs the texts box ticked`);
    await p.check('#sms'); await p.click('#go'); await p.waitForTimeout(500);
    const t = posts[1] || {};
    ok(t.phone === '+13125550188' && t.stocks === 'NVDA AAPL BRK.B' && / \| Text me at this number/.test(t.consent_text || '') && /STOP/.test(t.consent_text), `${name}: phone, stocks and the texts consent saved ${JSON.stringify({phone: t.phone, stocks: t.stocks})}`);

    await p.goto(BASE + 'index.html');
    await p.evaluate(() => { document.getElementById('company').value = 'spam'; });
    await p.fill('#email', 'bot@example.com'); await p.check('#agree'); await p.click('#go'); await p.waitForTimeout(300);
    ok(posts.length === 2 && await p.isVisible('#done'), `${name}: a bot that fills the hidden field is not saved`);

    // ---- the counts: names and the source only, nothing to the live Sheet ----
    const names = [...new Set(evs.map(e => e.ev))];
    ok(['visit', 'form', 'join'].every(n => names.includes(n)), `${name}: page counts sent ${JSON.stringify(names)}`);
    ok(evs.every(e => Object.keys(e).sort().join() === 'ev,source'), `${name}: counts carry only the event and the source`);
    ok(!google.length, `${name}: nothing sent to the live Sheet ${JSON.stringify(google)}`);
    ok(!errs.length, `${name}: no page errors ${JSON.stringify(errs)}`);
    await ctx.close();

    // ---- Terms and privacy ----
    const c = await b.newContext(v), q = await c.newPage(), qerr = [];
    q.on('pageerror', e => qerr.push(String(e))); q.on('console', m => { if (m.type() === 'error' && !/fonts\.g/.test(m.text())) qerr.push(m.text()); });
    await q.goto(BASE + 'terms.html'); await q.waitForTimeout(200);
    const tt = await q.evaluate(() => document.body.innerText);
    ok(await noSide(q) && /^Draft, to be reviewed by a lawyer before launch\./m.test(tt) && /\$5 a month/.test(tt) && /\$15 a month/.test(tt) && /renews monthly until you cancel/.test(tt)
      && /Cancel anytime online in one click/.test(tt) && /you keep access through the month you paid for/.test(tt) && /18 or older/.test(tt) && /not read yet/i.test(tt)
      && /coming soon/.test(tt) && /United States/.test(tt) && /30 days/.test(tt) && /partial refunds/i.test(tt) && /impersonal/.test(tt), `${name}: Terms cover the three plans, renewal, cancel, 18+, coming soon`);
    ok(!/weekly email|\u2014/.test(tt), `${name}: Terms: no weekly email, no em dashes`);
    ok(await q.evaluate(() => ['service', 'advice', 'billing', 'age', 'use', 'accuracy', 'liability', 'law', 'contact'].every(id => document.getElementById(id))), `${name}: Terms sections`);
    const mail = 'mailto:' + SHIPPED.CONTACT_EMAIL;
    ok(await q.getAttribute('a[data-contact-email]', 'href') === mail && await q.textContent('a[data-contact-email]') === SHIPPED.CONTACT_EMAIL && (await q.$$('a[href^="mailto:"]')).length === 1, `${name}: Terms contact comes from CONTACT_EMAIL in site.js`);
    ok(await q.$$eval('a[href*="billing.stripe.com"]', as => as.map(a => a.href)).then(h => h.length && h.every(x => x === SHIPPED.MANAGE_LINK)), `${name}: Terms link the same portal as the page`);
    await q.goto(BASE + 'privacy.html'); await q.waitForTimeout(200);
    const pt = await q.evaluate(() => document.body.innerText);
    ok(await noSide(q) && /Stripe customer ID/.test(pt) && /card details stay with Stripe/i.test(pt) && /never sell/i.test(pt) && /unsubscribe/i.test(pt) && /Deleting your data/.test(pt)
      && /watchlist/i.test(pt) && /phone number, only if you give one/i.test(pt) && /\$5 or \$15/.test(pt) && /saved in your browser on your device/.test(pt), `${name}: privacy covers sign-ups, plans and the app`);
    ok(!/weekly email|Crawler Kit|Investor Edition|GitHub|\u2014/.test(pt), `${name}: privacy: no weekly email or kit leftovers, no em dashes`);
    ok(await q.getAttribute('a[data-contact-email]', 'href') === mail, `${name}: privacy contact comes from CONTACT_EMAIL in site.js`);
    ok(!qerr.length, `${name}: Terms and privacy load with no errors ${JSON.stringify(qerr)}`);
    await c.close();
  }
  await b.close();
  done();
})();
