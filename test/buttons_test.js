// Every button and link on the landing page goes where it should. Runs the page as shipped (APP_URL still a
// placeholder, both Payment Links live), then with a test value swapped in for APP_URL, then with STRIPE_LINK_15
// emptied (the $15 button must fall back to "Opens soon"), at phone and desktop widths. Google, Stripe and the app
// address are stubbed (test/stubs.js): nothing real opens or is written, and no real checkout ever loads.
//   python3 -m http.server 8765 --bind 127.0.0.1 (in this folder), then: node test/buttons_test.js
const {pw, BASE, SHIPPED, swapConst, setup, ok, done} = require('./stubs');
const APP = 'https://app.example.test/desk/watch/';
const live = swapConst('APP_URL', APP), no15 = swapConst('STRIPE_LINK_15', '');
const VIEWS = [{name: 'phone-390', viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true},
  {name: 'desktop-1280', viewport: {width: 1280, height: 860}}];
const ALLOWED_EXTERNAL = [SHIPPED.STRIPE_LINK_5, SHIPPED.STRIPE_LINK_15, SHIPPED.MANAGE_LINK];

// every <a> and <button> on the page with where it goes
const inventory = p => p.$$eval('a, button', els => els.map(e => ({tag: e.tagName, id: e.id, text: e.textContent.trim().replace(/\s+/g, ' ').slice(0, 40),
  href: e.getAttribute('href'), type: e.getAttribute('type'), disabled: e.disabled === true, hidden: !!e.closest('[hidden]'), inForm: !!e.closest('form')})));

(async () => {
  ok([SHIPPED.STRIPE_LINK_5, SHIPPED.STRIPE_LINK_15].every(l => /^https:\/\/buy\.stripe\.com\/[A-Za-z0-9_]+$/.test(l)) && SHIPPED.STRIPE_LINK_5 !== SHIPPED.STRIPE_LINK_15 && /^https:\/\/billing\.stripe\.com\/p\/login\/[A-Za-z0-9_]+$/.test(SHIPPED.MANAGE_LINK), 'app.js ships two different live Payment Links ($5, $15) and the portal link');
  ok(SHIPPED.APP_URL === 'PASTE_APP_URL', 'APP_URL is still the placeholder (TODO)');
  const b = await pw.chromium.launch();
  for (const v of VIEWS) {
    const n = v.name;

    // ---- 1. as shipped ----
    const S = await setup(b, v);
    const {p} = S;
    await p.goto(BASE + 'index.html?src=tiktok'); await p.waitForTimeout(300);
    const inv = await inventory(p);
    const allIds = await p.$$eval('[id]', es => es.map(e => e.id)), ids = new Set(allIds);
    ok(allIds.length === ids.size, `${n}: no id is used twice ${JSON.stringify(allIds.filter((x, i) => allIds.indexOf(x) !== i))}`);
    const bad = [];
    for (const x of inv) {
      if (x.tag === 'BUTTON') { if (!(x.type === 'submit' && x.inForm)) bad.push('button with no job: ' + JSON.stringify(x)); continue; }
      const h = x.href || '';
      if (!h) bad.push('link with no href: ' + JSON.stringify(x));
      else if (h.startsWith('#')) { if (!ids.has(h.slice(1))) bad.push('anchor to a missing id: ' + h); }
      else if (/^https?:/.test(h)) { if (!ALLOWED_EXTERNAL.includes(h)) bad.push('unexpected address: ' + h); }
      else if (!/^(\.\/|terms\.html(#[a-z]+)?|privacy\.html)$/.test(h)) bad.push('unexpected local link: ' + h);
    }
    ok(!bad.length, `${n}: every link and button has a known destination (${inv.length} checked) ${JSON.stringify(bad)}`);
    const want = {'hero-go': '#waitlist', 'nav-plans': '#plans', 'cta': '#plans', 'step-go': '#waitlist', 'plan-free-go': '#waitlist', 'plan-p5-go': SHIPPED.STRIPE_LINK_5, 'plan-p15-go': SHIPPED.STRIPE_LINK_15, 'manage': SHIPPED.MANAGE_LINK};
    const got = Object.fromEntries(inv.filter(x => want[x.id]).map(x => [x.id, x.href]));
    ok(JSON.stringify(got, Object.keys(want).sort()) === JSON.stringify(want, Object.keys(want).sort()), `${n}: each button's address ${JSON.stringify(got)}`);
    ok((await p.$$eval('[data-manage]', as => as.map(a => a.href))).every(h => h === SHIPPED.MANAGE_LINK) && await p.isVisible('#manage'), `${n}: both "Manage or cancel" links go to the Stripe portal`);
    ok(/Join the free waitlist/.test(await p.textContent('#hero-go')) && await p.isVisible('[data-soon]') && await p.isHidden('[data-live]'), `${n}: before the app is hosted, "Open the app" reads "Join the free waitlist"`);
    // local pages and anchors resolve
    for (const page of ['terms.html', 'privacy.html']) ok((await p.request.get(BASE + page)).status() === 200, `${n}: ${page} is there`);

    // clicks: in-page buttons scroll to their section; the $5 button opens exactly the $5 checkout; the $15 one does nothing
    if (v.isMobile) await p.click('#nav-plans'); else await p.click('nav a.l[href="#plans"]');
    await p.waitForTimeout(900);
    ok(await p.evaluate(() => { const r = document.getElementById('plans').getBoundingClientRect(); return r.top > -5 && r.top < 200; }), `${n}: the header's Plans button lands on the plans`);
    await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(300);
    await p.click('#hero-go'); await p.waitForTimeout(900);
    ok(await p.evaluate(() => { const r = document.getElementById('waitlist').getBoundingClientRect(); return r.top > -5 && r.top < 200; }), `${n}: the hero button lands on the waitlist`);
    await p.locator('#plan-p5-go').scrollIntoViewIfNeeded();
    await Promise.all([p.waitForURL(/stripe\.com/), p.click('#plan-p5-go')]);
    ok(p.url() === SHIPPED.STRIPE_LINK_5 && S.stripe[0] === SHIPPED.STRIPE_LINK_5, `${n}: the $5 button opens the $5 Stripe checkout, nothing added to the address: ${S.stripe[0]}`);
    await p.waitForTimeout(300);
    ok(S.evs.some(e => e.ev === 'checkout') && S.evs.every(e => Object.keys(e).sort().join() === 'ev,source'), `${n}: the tap is counted as "started checkout", event and source only`);
    await p.goto(BASE + 'index.html?src=tiktok');
    await p.locator('#plan-p15-go').scrollIntoViewIfNeeded();
    await Promise.all([p.waitForURL(/stripe\.com/), p.click('#plan-p15-go')]);
    ok(p.url() === SHIPPED.STRIPE_LINK_15 && S.stripe[1] === SHIPPED.STRIPE_LINK_15 && S.stripe.length === 2, `${n}: the $15 button opens the $15 Stripe checkout, nothing added to the address: ${S.stripe[1]}`);
    await p.goto(BASE + 'index.html');
    await Promise.all([p.waitForURL(/billing\.stripe\.com/), p.click('#manage')]);
    ok(p.url() === SHIPPED.MANAGE_LINK, `${n}: "Manage or cancel" opens the portal`);
    // footer links
    await p.goto(BASE + 'index.html');
    await Promise.all([p.waitForURL(/terms\.html$/), p.click('footer a[href="terms.html"]')]);
    ok(await p.textContent('h1') === 'Terms', `${n}: footer Terms opens the Terms`);
    await Promise.all([p.waitForURL(/\/(index\.html)?$/), p.click('a.back')]);
    ok(await p.textContent('h1') === 'See what changed in your stocks.', `${n}: Terms' Back link returns to the page`);
    await Promise.all([p.waitForURL(/privacy\.html$/), p.click('footer a[href="privacy.html"]')]);
    ok(await p.textContent('h1') === 'Privacy notice', `${n}: footer Privacy opens the privacy notice`);
    await p.goto(BASE + 'index.html');
    await Promise.all([p.waitForURL(/terms\.html#contact$/), p.click('footer a[href="terms.html#contact"]')]);
    ok(await p.getAttribute('#contact + p a', 'href') === 'mailto:' + SHIPPED.CONTACT_EMAIL, `${n}: footer Contact lands on the contact address`);
    ok(!S.errs.length && !S.google.length, `${n}: no page errors, nothing to the live Sheet ${JSON.stringify(S.errs.concat(S.google))}`);
    await S.ctx.close();

    // ---- 2. preview mode: nothing opens Stripe ----
    const Pv = await setup(b, v);
    await Pv.p.goto(BASE + 'index.html?preview=1');
    await Pv.p.locator('#plan-p5-go').scrollIntoViewIfNeeded(); await Pv.p.click('#plan-p5-go'); await Pv.p.waitForTimeout(500);
    ok(!Pv.stripe.length && /index\.html\?preview=1/.test(Pv.p.url()) && /Preview/.test(await Pv.p.textContent('#toast')) && !Pv.evs.length, `${n}: ?preview=1 never opens Stripe or counts anything`);
    await Pv.ctx.close();

    // ---- 3. once APP_URL and the $15 link are set ----
    const L = await setup(b, v, live);
    await L.p.goto(BASE + 'index.html?src=tiktok'); await L.p.waitForTimeout(300);
    const linv = await inventory(L.p);
    const lgot = Object.fromEntries(linv.filter(x => ['hero-go', 'step-go', 'plan-free-go', 'plan-p5-go', 'plan-p15-go'].includes(x.id)).map(x => [x.id, x.tag + ' ' + x.href]));
    ok(lgot['hero-go'] === 'A ' + APP && lgot['step-go'] === 'A ' + APP && lgot['plan-free-go'] === 'A ' + APP && lgot['plan-p5-go'] === 'A ' + SHIPPED.STRIPE_LINK_5 && lgot['plan-p15-go'] === 'A ' + SHIPPED.STRIPE_LINK_15, `${n}: with APP_URL set, Open the app goes there and both plans still go to Stripe ${JSON.stringify(lgot)}`);
    ok(await L.p.textContent('#hero-go') === 'Open the app' && await L.p.isHidden('[data-soon]') && await L.p.isVisible('[data-live]') && await L.p.textContent('[data-wl-title]') === 'Not ready to start?', `${n}: the wording follows (Open the app, waitlist becomes "Not ready to start?")`);
    ok(!/app opens soon/.test(await L.p.textContent('#plan-p5 .renew')) && !/app opens soon/.test(await L.p.textContent('#plan-p15 .renew')), `${n}: no "app opens soon" line on either plan once the app is hosted`);
    await Promise.all([L.p.waitForURL(/app\.example\.test/), L.p.click('#hero-go')]);
    ok(L.p.url() === APP, `${n}: "Open the app" opens the app`);
    ok(!L.errs.length && !L.google.length, `${n}: no page errors with the links set`);
    await L.ctx.close();

    // ---- 4. if STRIPE_LINK_15 is ever emptied, the $15 button is disabled and opens nothing ----
    const E = await setup(b, v, no15);
    await E.p.goto(BASE + 'index.html'); await E.p.waitForTimeout(300);
    ok(await E.p.$eval('#plan-p15-go', x => x.tagName === 'BUTTON' && x.disabled && !x.getAttribute('href')) && /opens soon/i.test(await E.p.textContent('#plan-p15')), `${n}: with no $15 link, the button says "Opens soon" and is disabled`);
    const u0 = E.p.url();
    await E.p.locator('#plan-p15-go').scrollIntoViewIfNeeded(); await E.p.click('#plan-p15-go', {force: true}); await E.p.waitForTimeout(400);
    ok(E.p.url() === u0 && !E.stripe.length && !E.errs.length, `${n}: the disabled $15 button opens nothing`);
    await E.ctx.close();
  }
  await b.close();
  done();
})();
