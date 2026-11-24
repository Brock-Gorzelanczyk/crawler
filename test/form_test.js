// End-to-end check of the waitlist form in Chromium, with the sign-up endpoint and Stripe stubbed.
//   python3 -m http.server 8765 (in the waitlist folder), then: node test/form_test.js
const { chromium } = (() => { try { return require('playwright'); } catch (e) {
  return require(process.env.HOME + '/.npm/_npx/86170c4cd1c5da32/node_modules/playwright'); } })();
const BASE = process.env.BASE || 'http://127.0.0.1:8765/';
const EP = 'https://script.google.com/macros/s/TEST/exec', STRIPE = 'https://buy.stripe.com/test_123', BRIEF = 'https://buy.stripe.com/test_brief';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

(async () => {
  const b = await chromium.launch();
  for (const vp of [{width: 390, height: 844, name: 'phone'}, {width: 1280, height: 860, name: 'desktop'}]) {
    const ctx = await b.newContext({viewport: vp});
    const posts = [], errs = [];
    await ctx.route(BASE + 'app.js*', async r => { const res = await r.fetch(); let t = await res.text();
      t = t.replace(/const ENDPOINT = "[^"]*";/, `const ENDPOINT = "${EP}";`).replace(/const STRIPE_LINK = "[^"]*";/, `const STRIPE_LINK = "${STRIPE}";`);
      r.fulfill({response: res, body: t}); });
    const evs = [];
    await ctx.route(EP, r => { const d = Object.fromEntries(new URLSearchParams(r.request().postData())); (d.ev ? evs : posts).push(d); r.fulfill({status: 200, body: '{"ok":true}'}); });
    let stripeHit = null;
    await ctx.route(STRIPE + '**', r => { stripeHit = r.request().url(); r.fulfill({status: 200, contentType: 'text/html', body: '<h1>stripe stub</h1>'}); });
    const p = await ctx.newPage(); p.on('pageerror', e => errs.push(String(e))); p.on('console', m => { if (m.type() === 'error' && !/fonts.g/.test(m.text())) errs.push('console: ' + m.text()); });
    await p.goto(BASE + 'index.html?src=tiktok');
    await p.screenshot({path: `test/shot-${vp.name}.png`, fullPage: true});
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${vp.name}: no sideways scroll`);

    // bad input stays on the page and sends nothing
    await p.fill('#phone', '123'); await p.fill('#email', 'nope'); await p.click('#go');
    ok(posts.length === 0 && /10-digit/.test(await p.textContent('#phone-hint')) && /valid email/.test(await p.textContent('#email-hint')), `${vp.name}: bad phone/email blocked`);
    await p.fill('#phone', '3125550188'); await p.fill('#email', 'Test.User@Example.com'); await p.click('#go');
    ok(posts.length === 0 && /Tick the box/.test(await p.textContent('#formerr')), `${vp.name}: consent required`);
    ok(await p.inputValue('#phone') === '(312) 555-0188', `${vp.name}: phone formats as typed`);

    // free waitlist
    await p.check('#consent'); await p.click('#go'); await p.waitForTimeout(400);
    const w = posts[0] || {};
    ok(w.phone === '+13125550188' && w.email === 'test.user@example.com' && w.tier === 'waitlist' && w.consent === 'yes' && w.source === 'tiktok' && /STOP/.test(w.consent_text), `${vp.name}: waitlist row ${JSON.stringify({phone: w.phone, email: w.email, tier: w.tier, source: w.source})}`);
    ok(await p.isVisible('#done'), `${vp.name}: thank-you shown`);

    // founding access: saves the contact, then goes to Stripe with the email and phone attached
    await p.goto(BASE + 'index.html?src=tiktok');
    await p.check('input[value=founding]');
    ok(/\$50/.test(await p.textContent('#go')) && await p.isVisible('#terms') && /within minutes/.test(await p.textContent('#terms')), `${vp.name}: $50 button and pre-order terms shown`);
    await p.screenshot({path: `test/shot-${vp.name}-founding.png`});
    await p.fill('#phone', '+1 (646) 555-0123'); await p.fill('#email', 'buyer@example.com'); await p.check('#consent');
    await p.click('#go'); await p.waitForTimeout(800);
    const f = posts[1] || {};
    ok(f.tier === 'founding_checkout_started' && f.phone === '+16465550123', `${vp.name}: founding row saved before checkout`);
    ok(stripeHit === STRIPE, `${vp.name}: Stripe opened with no email or phone in the address: ${stripeHit}`);

    // a bot that fills the hidden field is not saved
    await p.goto(BASE + 'index.html'); await p.evaluate(() => document.getElementById('company').value = 'spam');
    await p.fill('#phone', '3125550199'); await p.fill('#email', 'bot@example.com'); await p.check('#consent'); await p.click('#go'); await p.waitForTimeout(300);
    ok(posts.length === 2, `${vp.name}: honeypot not saved`);

    // weekly filings brief, as shipped (no Stripe link pasted yet): the plan card picks it, the contact is saved,
    // the click is counted, nobody is sent to a checkout, and the page says it is opening soon
    await p.goto(BASE + 'index.html?src=tiktok');
    ok(await p.isVisible('.plan.brief') && /\$10/.test(await p.textContent('.plan.brief .price')) && /not recommendations/i.test(await p.textContent('.plan.brief')), `${vp.name}: brief plan card shown at $10 a month`);
    ok(await p.evaluate(() => { const o = [...document.querySelectorAll('input[name=tier]')].map(i => i.value); return o.join() === 'waitlist,brief,founding,investor'; }), `${vp.name}: brief sits between the waitlist and the Kit in the form`);
    await p.click('.plan.brief'); await p.waitForTimeout(700);
    ok(await p.isChecked('input[value=brief]'), `${vp.name}: brief card picks the brief plan`);
    ok(/weekly brief · \$10\/mo/.test(await p.textContent('#go')) && await p.isVisible('#terms-brief') && !(await p.isVisible('#terms')) && /no ratings and no advice/.test(await p.textContent('#terms-brief')) && /cancel any time/.test(await p.textContent('#terms-brief')), `${vp.name}: brief button and its own terms shown`);
    await p.locator('#join').screenshot({path: `test/shot-${vp.name}-brief.png`});
    stripeHit = null; const before = posts.length, url0 = p.url();
    await p.fill('#phone', '(415) 555-0142'); await p.fill('#email', 'brief@example.com'); await p.check('#consent');
    await p.click('#go'); await p.waitForTimeout(800);
    const bi = posts[before] || {};
    ok(posts.length === before + 1 && bi.tier === 'brief_interest' && bi.phone === '+14155550142' && bi.email === 'brief@example.com', `${vp.name}: brief interest row saved ${JSON.stringify({tier: bi.tier})}`);
    ok(stripeHit === null && p.url() === url0, `${vp.name}: placeholder brief link opens no checkout`);
    ok(await p.isVisible('#done') && /Opening soon\. You're on the list\./.test(await p.textContent('#done-h')) && /not been charged/.test(await p.textContent('#done-p')), `${vp.name}: "opening soon" state shown`);
    ok(evs.some(e => e.ev === 'brief' && e.source === 'tiktok') && evs.filter(e => e.ev === 'checkout').length === 1, `${vp.name}: brief click counted under its own event`);
    // the other plans' terms are untouched when switching back
    await p.goto(BASE + 'index.html'); await p.check('input[value=brief]'); await p.check('input[value=investor]');
    ok(/\$249/.test(await p.textContent('#go')) && await p.isVisible('#terms') && !(await p.isVisible('#terms-brief')) && /filled brain/.test(await p.textContent('#terms')), `${vp.name}: investor button and terms unchanged after visiting brief`);
    await p.check('input[value=waitlist]');
    ok(await p.textContent('#go') === 'Join the waitlist' && !(await p.isVisible('#terms')) && !(await p.isVisible('#terms-brief')), `${vp.name}: waitlist shows no terms`);
    ok(await p.evaluate(() => !/—/.test(document.body.innerText)), `${vp.name}: no em dashes in page copy`);

    const names = evs.map(e => e.ev);
    ok(names.includes('visit') && names.includes('join') && names.includes('checkout') && evs.some(e => e.ev === 'visit' && e.source === 'tiktok'), `${vp.name}: page counts sent ${JSON.stringify(names)}`);
    ok(evs.every(e => Object.keys(e).sort().join() === 'ev,source'), `${vp.name}: counts carry only the event and source`);
    ok(errs.length === 0, `${vp.name}: page errors ${JSON.stringify(errs)}`);

    // once a real Stripe link is pasted into BRIEF_LINK the brief behaves like the other paid plans
    const ctx2 = await b.newContext({viewport: vp}); const posts2 = [], evs2 = []; let briefHit = null;
    await ctx2.route(BASE + 'app.js*', async r => { const res = await r.fetch(); let t = await res.text();
      t = t.replace(/const ENDPOINT = "[^"]*";/, `const ENDPOINT = "${EP}";`).replace(/const BRIEF_LINK = "[^"]*";/, `const BRIEF_LINK = "${BRIEF}";`);
      r.fulfill({response: res, body: t}); });
    await ctx2.route(EP, r => { const d = Object.fromEntries(new URLSearchParams(r.request().postData())); (d.ev ? evs2 : posts2).push(d); r.fulfill({status: 200, body: '{"ok":true}'}); });
    await ctx2.route(BRIEF + '**', r => { briefHit = r.request().url(); r.fulfill({status: 200, contentType: 'text/html', body: '<h1>stripe stub</h1>'}); });
    const p2 = await ctx2.newPage();
    await p2.goto(BASE + 'index.html?src=tiktok'); await p2.check('input[value=brief]');
    ok(/Continue to payment · \$10\/mo/.test(await p2.textContent('#go')), `${vp.name}: brief with a live link shows the payment button`);
    await p2.fill('#phone', '4155550143'); await p2.fill('#email', 'sub@example.com'); await p2.check('#consent');
    await p2.click('#go'); await p2.waitForTimeout(800);
    ok((posts2[0] || {}).tier === 'brief_checkout_started' && briefHit === BRIEF && evs2.some(e => e.ev === 'brief') && !evs2.some(e => e.ev === 'checkout'), `${vp.name}: brief with a live link saves the row and opens Stripe: ${briefHit}`);
    await ctx2.close();
    await ctx.close();
  }
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
})();
