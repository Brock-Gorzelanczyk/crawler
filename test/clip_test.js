// The Crawler clip on phones. WebKit with an iPhone profile: no <video> may ever exist (in-app browsers like TikTok's
// throw a playing video full screen), the clip is a moving image. Chromium: a muted inline video; if autoplay is
// blocked or something takes it full screen, the animated WebP replaces it. No tap ever opens anything.
// The clip starts only when it comes near the screen, so each check scrolls to it first.
// Google is stubbed and app.js gets a TEST endpoint, so running this never counts a visit on the live Sheet.
//   python3 -m http.server 8765 --bind 127.0.0.1, then: node test/clip_test.js   (BASE=https://... for the live page)
const {pw, BASE, EP, swapConst, ok, done} = require('./stubs');
const local = !BASE.startsWith('https');
const google = [];
async function page(browser, ctxOpts, init) {
  const ctx = await browser.newContext(ctxOpts);
  await ctx.route(/^https:\/\/script\.google(usercontent)?\.com\//, r => { if (r.request().url() !== EP) google.push(r.request().url()); r.fulfill({status: 200, body: '{}'}); });
  await ctx.route(/\/app\.js(\?|$)/, async r => { const res = await r.fetch(); r.fulfill({response: res, body: swapConst('ENDPOINT', EP)(await res.text())}); });
  // http://127.0.0.1 has no https, so the page's upgrade-insecure-requests would break every image in WebKit locally
  if (local) await ctx.route(BASE + 'index.html*', async r => { const res = await r.fetch(); r.fulfill({response: res, body: (await res.text()).replace('; upgrade-insecure-requests', '')}); });
  if (init) await ctx.addInitScript(init);
  const p = await ctx.newPage(); p.errs = []; p.on('pageerror', e => p.errs.push(String(e)));
  await ctx.addInitScript(() => { window.__videos = 0; new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => { if (n.nodeName === 'VIDEO') window.__videos++; }))).observe(document, {childList: true, subtree: true}); });
  await p.goto(BASE + 'index.html?src=tiktok&nc=' + Date.now());
  return p;
}
const src = (p, id) => p.evaluate(id => { const e = document.getElementById(id); return e.tagName + ' ' + (e.currentSrc || e.src || ''); }, id);
// scroll the clip's frame on screen and wait until the clip is what `re` expects (e.g. the MP4 image, the WebP, a VIDEO)
async function bringIn(p, id, re) {
  await p.evaluate(id => document.getElementById(id).parentNode.scrollIntoView({block: 'center'}), id);
  await p.waitForFunction(([id, re]) => { const e = document.getElementById(id); return new RegExp(re).test(e.tagName + ' ' + (e.currentSrc || e.src || '')); }, [id, re.source], {timeout: 25000}).catch(() => {});
  await p.waitForTimeout(600);
}
const moving = async (p, id) => { const el = p.locator('#' + id); await p.waitForTimeout(700);
  const a = await el.screenshot(); await p.waitForTimeout(1200); const b = await el.screenshot(); return !a.equals(b); };
const info = (p, id) => p.evaluate(id => { const e = document.getElementById(id); return {tag: e.tagName, src: (e.currentSrc || e.src || '').replace(/^.*\//, '').slice(0, 40), paused: e.paused, fs: !!(document.fullscreenElement || e.webkitDisplayingFullscreen)}; }, id);

(async () => {
  const iphone = pw.devices['iPhone 13'];
  // 0. until it comes near the screen, the clip is only its poster (phones that never scroll down never download it)
  { const b = await pw.webkit.launch(); const p = await page(b, {...iphone});
    await p.waitForTimeout(1500);
    ok(/crawler-poster\.jpg/.test(await src(p, 'crawl')), 'iPhone: the clip waits as its poster until it is near the screen ' + await src(p, 'crawl'));
    // 1. iPhone (WebKit): moving images, never a <video>, taps do nothing
    await bringIn(p, 'crawl', /^IMG .*\.mp4/);
    const mv = await moving(p, 'crawl'), i = await info(p, 'crawl');
    ok(i.tag === 'IMG' && /\.mp4/.test(i.src) && mv, `iPhone crawl: plays as a moving image ${JSON.stringify(i)} moving=${mv}`);
    const box = await p.locator('#crawl').boundingBox(); await p.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2); await p.waitForTimeout(800);
    const j = await info(p, 'crawl'); ok(j.tag === 'IMG' && !j.fs && await moving(p, 'crawl'), 'iPhone crawl: a tap opens nothing, still moving');
    ok(await p.evaluate(() => window.__videos === 0 && !document.querySelector('video')), 'iPhone: no video player ever on the page');
    await p.screenshot({path: (process.env.SHOTS || 'test') + '/clip-iphone.png'});
    // the MP4-as-image fails: the WebP takes over
    const p2 = await page(b, {...iphone});
    await p2.route('**/*.mp4*', r => r.abort()); await p2.reload();
    await bringIn(p2, 'crawl', /^IMG .*\.webp/);
    const k = await info(p2, 'crawl'); ok(k.tag === 'IMG' && /\.webp/.test(k.src) && await moving(p2, 'crawl'), `iPhone, MP4 image fails: WebP plays ${JSON.stringify(k)}`);
    ok(!p.errs.length && !p2.errs.length, 'iPhone: no page errors ' + JSON.stringify(p.errs.concat(p2.errs)));
    await b.close(); }

  // 2. Android-like (Chromium): inline video; blocked autoplay or forced full screen falls back to the WebP
  { const b = await pw.chromium.launch(); const android = pw.devices['Pixel 7'];
    const p = await page(b, {...android});
    await bringIn(p, 'crawl', /^VIDEO/); await p.waitForTimeout(1000);
    let i = await info(p, 'crawl'); ok(i.tag === 'VIDEO' && !i.paused && await moving(p, 'crawl'), `Android crawl: inline video plays ${JSON.stringify(i)}`);
    const p2 = await page(b, {...android}, () => { HTMLMediaElement.prototype.play = function () { return Promise.reject(new DOMException('blocked', 'NotAllowedError')); };
      Object.defineProperty(HTMLMediaElement.prototype, 'autoplay', {get() { return false; }, set() {}});
      const sa = Element.prototype.setAttribute; Element.prototype.setAttribute = function (k, v) { if (this instanceof HTMLMediaElement && k === 'autoplay') return; return sa.call(this, k, v); }; });
    await bringIn(p2, 'crawl', /^IMG .*\.webp/);   // 4 s on screen without playing, then the WebP downloads (about 10 MB)
    i = await info(p2, 'crawl'); ok(i.tag === 'IMG' && /\.webp/.test(i.src) && await moving(p2, 'crawl'), `Android, autoplay blocked: crawler falls back to WebP ${JSON.stringify(i)}`);
    const p3 = await page(b, {...android});
    await bringIn(p3, 'crawl', /^VIDEO/);
    await p3.evaluate(() => { const x = document.createElement('button'); x.id = 'fsx'; x.textContent = 'fs'; x.style.cssText = 'position:fixed;top:0;left:0;z-index:99'; x.onclick = () => document.getElementById('crawl').requestFullscreen().catch(() => {}); document.body.append(x); });
    await p3.click('#fsx'); await p3.waitForTimeout(1500);
    i = await info(p3, 'crawl'); ok(i.tag === 'IMG' && !i.fs && /\.webp/.test(i.src), `Android, something forces full screen: back inline as WebP ${JSON.stringify(i)}`);
    ok(!p.errs.length && !p2.errs.length && !p3.errs.length, 'Android: no page errors');
    await b.close(); }
  ok(!google.length, 'nothing sent to the live Sheet ' + JSON.stringify(google));
  done();
})();
