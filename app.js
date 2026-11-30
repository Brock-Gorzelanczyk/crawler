"use strict";
// The landing page. site.js runs first (frame guard, contact address, year).

// ---- Settings (see README.md) ----
// Where sign-ups and the page's counts go: the Google Apps Script web app (the Sheet "Crawler waitlist").
const ENDPOINT = "https://script.google.com/macros/s/AKfycbxHdsnal13aemM0TY9q9-XC2QKrVZQSOW1f_0dDlLeZuQCJOMs3L9LgKoj0UFtCmP0b/exec";
// TODO before launch: the hosted app's address (https://...). Until it is one, every "Open the app" button reads
// "Join the free waitlist" and goes to the sign-up form on this page.
const APP_URL = "PASTE_APP_URL";
// The $5 a month plan (founding price): the live Stripe Payment Link "Web Crawler: Founding Member".
const STRIPE_LINK_5 = "https://buy.stripe.com/5kQeVd1cAbFOaNB7ARfMA03";
// The $15 a month plan: the live Stripe Payment Link "Web Crawler: Pro". If this is ever not a buy.stripe.com link,
// the $15 button is disabled and says "Opens soon".
const STRIPE_LINK_15 = "https://buy.stripe.com/7sY6oHg7udNW2h57ARfMA04";
// Manage or cancel: the Stripe customer portal login. Cancelling there takes effect at the end of the month paid for.
// If it is not a billing.stripe.com/p/login link, every "Manage or cancel" link on the page stays hidden.
const MANAGE_LINK = "https://billing.stripe.com/p/login/4gMbJ17AYaBK8Ft8EVfMA00";

const isStripeLink = s => /^https:\/\/buy\.stripe\.com\/[A-Za-z0-9_]+$/.test(s);
const isPortalLink = s => /^https:\/\/billing\.stripe\.com\/p\/login\/[A-Za-z0-9_]+$/.test(s);
const isAppUrl = s => /^https:\/\/[A-Za-z0-9.-]+\.[A-Za-z]{2,}(\/[^\s"'<>]*)?$/.test(s);
const APP_LIVE = isAppUrl(APP_URL);

// ---- The plans. Copied from the app, ~/bmg-capital-site/desk/watch/config.js (PLANS and ROWS), on 2026-11-29.
// Change a plan there and here together: test/form_test.js fails when the page and the app disagree.
const PLANS = {
  free: {name: "Free",     price: "$0",  per: "",       stocks: 1,        changes: "latest", ranges: ["1M", "3M"], tradePrices: false, pins: 3,
         alerts: "filings", reads: 3,   export: false},
  p5:   {name: "$5 plan",  price: "$5",  per: "/month", stocks: 10,       changes: "full",   ranges: "all",        tradePrices: true,  pins: Infinity,
         alerts: "filings", reads: 25,  export: true},
  p15:  {name: "$15 plan", price: "$15", per: "/month", stocks: Infinity, changes: "full",   ranges: "all",        tradePrices: true,  pins: Infinity,
         alerts: "instant", reads: 100, export: true}
};
const ORDER = ["free", "p5", "p15"];
// The app's rows, word for word. The one change: alerts aren't built yet, so that row says "(coming soon)".
const SOON = " (coming soon)";
const ROWS = [
  ["Stocks on your list", p => p.stocks === Infinity ? "Unlimited" : String(p.stocks)],
  ["What changed", p => p.changes === "full" ? "Every item, each with its page" : "The latest item only"],
  ["Insider trades and filings", p => p.ranges === "all" ? "All of them, with the price each insider traded at" : "The last 3 months"],
  ["Alerts", p => ({Free: "A phone notification when it files", "$5 plan": "When your stocks file (phone or email)", "$15 plan": "Instant insider-trade alerts, plus the $5 alerts"})[p.name] + SOON],
  ["Crawler reads a month", p => String(p.reads)],
  ["Export for your AI", p => p.export ? "Yes" : "No"]
];
// What the page adds around each plan: the line under the price, the checkout link and the renewal terms.
const CARD = {
  free: {line: "Follow 1 company: a phone notification when it files, and its latest change.", under: "No card needed."},
  p5:   {badge: "Founding price", line: `Every change and every insider trade, for up to ${PLANS.p5.stocks} companies.`, link: STRIPE_LINK_5,
         renew: "$5 a month, renews monthly until you cancel. Cancel anytime online. Founding members keep $5 a month for as long as they stay subscribed."},
  p15:  {line: "Unlimited stocks and the most Crawler reads.", link: STRIPE_LINK_15,
         renew: "$15 a month, renews monthly until you cancel. Cancel anytime online.", soon: "Checkout for the $15 plan opens soon."}
};

// ?preview=1: a look-only copy that never writes to the Sheet and never opens Stripe
const LOCAL = new URLSearchParams(location.search).get("preview") === "1";
const $ = id => document.getElementById(id);
function el(tag, props, ...kids) {
  const n = document.createElement(tag);
  for (const k in props || {}) {
    const v = props[k]; if (v == null || v === false) continue;
    if (k === "class") n.className = v; else if (k === "text") n.textContent = v; else n.setAttribute(k, v === true ? "" : v);
  }
  kids.flat().forEach(k => { if (k != null && k !== false) n.append(k); });
  return n;
}
function toast(msg) { const t = $("toast"); if (!t) return; t.textContent = msg; t.classList.add("on"); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("on"), 5000); }

// ---- counts, not tracking: how many people the page reached and how far they got (the Sheet's Visits tab).
// Each event sends only its name and the ?src= tag. No phone, email, cookie, IP or device id; each counts once per page load.
//   visit: the page loaded   form: the plans or the sign-up form was on screen   join: joined the waitlist
//   checkout: tapped a paid plan's button (Stripe checkout opens)   crawl: the clip was on screen for 3 seconds
const SRC = (new URLSearchParams(location.search).get("src") || (document.referrer ? (() => { try { return new URL(document.referrer).hostname; } catch (e) { return "direct"; } })() : "direct")).slice(0, 40);
const sentEv = {};
function ev(name) {
  if (!ENDPOINT || LOCAL || sentEv[name]) return; sentEv[name] = 1;
  const body = new URLSearchParams({ev: name, source: SRC});
  try { if (navigator.sendBeacon && navigator.sendBeacon(ENDPOINT, body)) return; } catch (e) {}
  fetch(ENDPOINT, {method: "POST", mode: "no-cors", keepalive: true, headers: {"Content-Type": "application/x-www-form-urlencoded"}, body}).catch(() => {});
}
ev("visit");

// ---- the three plans ----
(function drawPlans() {
  const box = $("plan-cards"); if (!box) return;
  box.textContent = "";
  ORDER.forEach(id => {
    const p = PLANS[id], c = CARD[id], paid = id !== "free", live = paid && isStripeLink(c.link || "");
    let btn, under;
    if (!paid) { btn = el("a", {class: "btn wide ghost", id: "plan-free-go", href: "#waitlist", "data-app": true}, el("span", {"data-app-label": true, text: "Join the free waitlist"})); under = c.under; }
    else if (live) {
      btn = el("a", {class: "btn wide", id: `plan-${id}-go`, href: c.link, "data-checkout": id, text: `Get the ${p.name}`});
      // before the app is hosted, someone who pays is told plainly that the app link comes by email
      under = c.renew + (APP_LIVE ? "" : " The app opens soon: we'll email you the link the day it does.");
    } else { btn = el("button", {class: "btn wide", id: `plan-${id}-go`, type: "button", disabled: true, "aria-disabled": "true", text: "Opens soon"}); under = c.soon; }
    const rows = el("ul", {class: "rows"}, ROWS.map(([k, f]) => { const v = f(p);
      return el("li", null, el("span", {class: "k", text: k}), el("span", {class: "v" + (/^(None|No)$/.test(v) ? " no" : ""), text: v})); }));
    box.append(el("article", {class: "plan" + (id === "p5" ? " hi" : ""), id: `plan-${id}`, "aria-labelledby": `plan-${id}-h`},
      c.badge ? el("p", {class: "badge", text: c.badge}) : null,
      el("h3", {class: "pname", id: `plan-${id}-h`, text: p.name}),
      el("p", {class: "price"}, el("b", {text: p.price}), p.per === "/month" ? "a month" : null),
      el("p", {class: "pline", text: c.line}),
      btn,
      el("p", {class: "renew", text: under}),
      rows));
  });
})();

// ---- "Open the app": the hosted app once APP_URL is set; until then the free waitlist on this page ----
document.querySelectorAll("[data-app]").forEach(a => {
  if (!APP_LIVE) return;
  a.href = APP_URL;
  const l = a.querySelector("[data-app-label]"); if (l) l.textContent = "Open the app";
});
document.querySelectorAll("[data-soon]").forEach(n => { n.hidden = APP_LIVE; });
document.querySelectorAll("[data-live]").forEach(n => { n.hidden = !APP_LIVE; });
if (APP_LIVE) {
  const t = document.querySelector("[data-wl-title]"), s = document.querySelector("[data-wl-sub]");
  if (t) t.textContent = "Not ready to start?";
  if (s) s.textContent = "Leave your email and we'll tell you what's new in the Crawler. Up to 4 emails a month, unsubscribe anytime.";
}

// ---- Manage or cancel (the Stripe portal) ----
document.querySelectorAll("[data-manage]").forEach(a => {
  const ok = isPortalLink(MANAGE_LINK), wrap = a.closest("[data-manage-wrap]") || a;
  if (ok) a.href = MANAGE_LINK;
  wrap.hidden = !ok;
});

// ---- a paid plan's button: count it, then Stripe's checkout opens (an ordinary link, same tab) ----
document.addEventListener("click", e => {
  const a = e.target.closest("a[data-checkout]"); if (!a) return;
  if (LOCAL) { e.preventDefault(); toast(`Preview: the live page opens the ${PLANS[a.dataset.checkout].price} a month Stripe checkout here.`); return; }
  ev("checkout");
});

// ---- the header gets a hairline once the page scrolls under it; phones get a pinned "See plans" button ----
(() => {
  const h = $("top"), cta = $("cta"), hero = $("hero-go"), foot = document.querySelector("footer");
  const zones = [$("plans"), $("waitlist")].filter(Boolean);
  let queued = false;
  const draw = () => {
    queued = false;
    if (h) h.classList.toggle("stuck", scrollY > 8);
    if (!cta) return;
    const heroGone = !hero || hero.getBoundingClientRect().bottom < 70;
    const inZone = zones.some(z => { const r = z.getBoundingClientRect(); return r.top < innerHeight - 90 && r.bottom > 90; });
    const atFoot = foot && foot.getBoundingClientRect().top < innerHeight - 40;
    cta.classList.toggle("off", !heroGone || inZone || atFoot);
  };
  const ask = () => { if (!queued) { queued = true; requestAnimationFrame(draw); } };
  addEventListener("scroll", ask, {passive: true}); addEventListener("resize", ask); draw();
})();

// ---- "reached the form" counts once a plan card or the sign-up form has been on screen for 0.6 s ----
// (each card is watched on its own: the three stacked cards are taller than a small phone's screen)
if ("IntersectionObserver" in window) {
  let t = null; const on = new Set();
  const io = new IntersectionObserver(es => {
    es.forEach(x => { if (x.isIntersecting) on.add(x.target); else on.delete(x.target); });
    if (on.size && !t) t = setTimeout(() => { ev("form"); io.disconnect(); }, 600);
    else if (!on.size && t) { clearTimeout(t); t = null; }
  }, {threshold: 0.5});
  document.querySelectorAll("#plan-cards .plan, #wl").forEach(n => io.observe(n));
}

// ---- the waitlist form: email required; phone and stocks optional (texts need their own tick) ----
const form = $("wl");
function digits(s) { return (s || "").replace(/\D/g, ""); }
// US numbers: (555) 123-4567 as you type; stored as +15551234567
function e164(raw) {
  let d = digits(raw);
  if (/^\+/.test(raw.trim()) && !raw.trim().startsWith("+1")) return d.length >= 8 && d.length <= 15 ? "+" + d : null;   // non-US with country code
  if (d.length === 11 && d[0] === "1") d = d.slice(1);
  return d.length === 10 && /^[2-9]\d{2}[2-9]/.test(d) ? "+1" + d : null;
}
const okEmail = s => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s.trim());
// "nvda, aapl msft" -> ["NVDA","AAPL","MSFT"]; null if any piece is not a ticker or there are more than 10
function tickers(raw) {
  const t = [...new Set((raw || "").toUpperCase().replace(/\$/g, "").split(/[\s,;]+/).filter(Boolean))];
  return t.length <= 10 && t.every(x => /^[A-Z][A-Z0-9]{0,5}([.-][A-Z0-9]{1,2})?$/.test(x)) ? t : null;
}
function drawSms() {
  const has = $("phone").value.trim() !== "", row = $("sms-row");
  row.hidden = !has; if (!has) $("sms").checked = false;
}
if (form) {
  $("phone").addEventListener("input", e => {
    const v = e.target.value;
    if (!(v.trim().startsWith("+") && !v.trim().startsWith("+1"))) {
      let d = digits(v); if (d.length === 11 && d[0] === "1") d = d.slice(1); d = d.slice(0, 10);
      e.target.value = d.length > 6 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : d.length > 3 ? `(${d.slice(0, 3)}) ${d.slice(3)}` : d;
    }
    e.target.classList.remove("bad"); $("phone-hint").textContent = ""; drawSms();
  });
  $("email").addEventListener("input", e => { e.target.classList.remove("bad"); $("email-hint").textContent = ""; });
  $("stocks").addEventListener("input", e => { e.target.classList.remove("bad"); $("stocks-hint").textContent = ""; });
  drawSms();

  form.addEventListener("submit", async e => {
    e.preventDefault();
    $("formerr").textContent = "";
    const rawPhone = $("phone").value.trim(), phone = rawPhone ? e164(rawPhone) : "", email = $("email").value.trim().toLowerCase();
    const stocks = tickers($("stocks").value);
    let bad = false, openMore = false;
    if (!okEmail(email)) { $("email").classList.add("bad"); $("email-hint").textContent = "Enter a valid email."; bad = true; }
    if (!stocks) { $("stocks").classList.add("bad"); $("stocks-hint").textContent = "Up to 10 tickers, like NVDA, AAPL."; bad = openMore = true; }
    if (phone === null) { $("phone").classList.add("bad"); $("phone-hint").textContent = "Enter a 10-digit US number, or +country code. Or leave it blank."; bad = openMore = true; }
    if (!$("agree").checked) { $("formerr").textContent = "Tick the box to confirm you're 18 or older and agree to the Terms."; bad = true; }
    else if (phone && !$("sms").checked) { $("formerr").textContent = "Tick the box to get texts, or leave the phone blank."; bad = openMore = true; }
    if (openMore) $("more").open = true;
    if (bad) return;
    if ($("company").value) { showDone(); return; }   // a bot filled the hidden field
    if (LOCAL) { toast("Preview: nothing was saved."); showDone(); return; }
    if (!ENDPOINT) { $("formerr").textContent = "Sign-ups aren't connected yet."; return; }
    const said = s => s.replace(/\s+/g, " ").trim();
    const body = new URLSearchParams({
      phone, email, stocks: stocks.join(" "), tier: "waitlist", consent: "yes", age: "18+",
      // what they ticked, word for word: the 18+, Terms and email box, and the texts box when they gave a phone
      consent_text: said($("agree-text").textContent) + (phone ? " | " + said($("sms-text").textContent) : ""),
      source: SRC, tz: Intl.DateTimeFormat().resolvedOptions().timeZone || ""
    });
    const btn = $("go"); btn.disabled = true; btn.textContent = "Joining...";
    try {
      // Apps Script answers with a redirect that browsers block for reading; no-cors still delivers the row
      await fetch(ENDPOINT, {method: "POST", mode: "no-cors", headers: {"Content-Type": "application/x-www-form-urlencoded"}, body});
      ev("join");
      showDone();
    } catch (err) {
      $("formerr").textContent = "Couldn't reach the server. Check your connection and try again.";
      btn.disabled = false; btn.textContent = "Join the waitlist";
    }
  });
}
function showDone() {
  if (APP_LIVE) $("done-p").textContent = "We'll email you what's new, up to 4 emails a month.";
  $("formwrap").style.display = "none"; $("done").classList.add("on");
}

// ---- The clip (the Crawler reading a filing). The page ships its poster; the moving version starts only when the
// clip comes near the screen, so phones that never scroll that far never download it.
// iPhone and iPad: every browser there is WebKit, including the TikTok and Instagram in-app browsers, and those
// in-app browsers throw any playing <video> into the full-screen player (closing it just reopens it). So on iOS
// there is no <video> at all: the clip is an <img> whose source is the MP4, which WebKit plays like a GIF (muted,
// looping, inline, nothing to tap). If that image fails, an animated WebP.
// Everywhere else: a muted looping <video>. If it has not started after 4 s on screen (an in-app browser that
// blocks autoplay), or anything takes it full screen, the animated WebP replaces it.
// Devices set to reduce motion keep the still poster.
const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const hasIO = "IntersectionObserver" in window;
const STILL = matchMedia("(prefers-reduced-motion: reduce)").matches;
const clips = Array.from(document.querySelectorAll("img[data-mp4]")).map(el => ({el, frame: el.parentNode, mp4: el.dataset.mp4, webp: el.dataset.webp, done: false, started: false}));

function swapIn(c, node) { node.className = c.el.className; node.id = c.el.id; c.el.replaceWith(node); c.el = node; }
function asImage(c, src, onfail) {                 // load off-page first, so the poster stays up until it is ready
  const i = new Image(); i.alt = c.el.getAttribute("alt") || c.el.getAttribute("aria-label") || ""; i.decoding = "async";
  i.onload = () => { if (i.naturalWidth) swapIn(c, i); else if (onfail) onfail(); };
  i.onerror = () => { if (onfail) onfail(); };
  i.src = src;
}
const toWebp = c => { if (c.done) return; c.done = true; asImage(c, c.webp); };

function asVideo(c) {
  const v = document.createElement("video");
  v.muted = true; v.defaultMuted = true; v.loop = true; v.playsInline = true; v.autoplay = true;
  ["muted", "playsinline", "webkit-playsinline", "loop", "autoplay"].forEach(k => v.setAttribute(k, ""));
  v.preload = "auto"; v.poster = c.el.getAttribute("src"); v.setAttribute("aria-label", c.el.getAttribute("alt") || "");
  v.src = c.mp4; swapIn(c, v);
  let seen = 0, last = Date.now();
  const tryPlay = () => { v.muted = true; try { const p = v.play(); if (p && p.catch) p.catch(() => {}); } catch (e) {} };
  const visible = () => !hasIO || c.on;
  const bail = () => { try { if (document.fullscreenElement === v) document.exitFullscreen(); if (v.webkitDisplayingFullscreen) v.webkitExitFullscreen(); } catch (e) {}
    v.pause(); toWebp(c); };
  v.addEventListener("webkitbeginfullscreen", bail);
  document.addEventListener("fullscreenchange", () => { if (document.fullscreenElement === v) bail(); });
  ["loadedmetadata", "canplay"].forEach(n => v.addEventListener(n, () => { if (visible() && v.paused) tryPlay(); }));
  const tick = setInterval(() => {
    if (c.el !== v) return clearInterval(tick);
    const now = Date.now(); if (visible()) seen += now - last; last = now;
    if (!visible()) { if (!v.paused) v.pause(); return; }
    if (v.paused) tryPlay();
    if (seen > 4000 && (v.paused || v.currentTime < 0.2)) { clearInterval(tick); toWebp(c); }
  }, 500);
  const unlock = () => { if (visible() && v.paused) tryPlay(); };
  document.addEventListener("touchend", unlock, {once: true, passive: true});
  document.addEventListener("click", unlock, {once: true});
  return v;
}
function startClip(c) {
  if (c.started || STILL) return; c.started = true;
  if (IOS) asImage(c, c.mp4, () => toWebp(c)); else asVideo(c);
}

if (hasIO) {
  // watch the frames, which stay put while the clip inside them is swapped (watching the clip itself loses it at the swap)
  const near = new IntersectionObserver(es => es.forEach(e => { const c = clips.find(x => x.frame === e.target); if (c && e.isIntersecting) { startClip(c); near.unobserve(e.target); } }), {rootMargin: "400px 0px"});
  const vis = new IntersectionObserver(es => es.forEach(e => { const c = clips.find(x => x.frame === e.target); if (c) c.on = e.isIntersecting; }), {threshold: 0.25});
  // the "crawl" count: the clip's frame on screen for 3 seconds in a row
  let held = null;
  const seen = new IntersectionObserver(es => es.forEach(e => {
    if (e.isIntersecting) { if (!held) held = setTimeout(() => { ev("crawl"); seen.disconnect(); }, 3000); }
    else { clearTimeout(held); held = null; }
  }), {threshold: 0.5});
  clips.forEach(c => { near.observe(c.frame); vis.observe(c.frame); seen.observe(c.frame); });
} else clips.forEach(startClip);
