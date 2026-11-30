"use strict";
// never run inside someone else's frame (clickjacking): GitHub Pages cannot send a frame-ancestors header
if (window.top !== window.self) { try { window.top.location = window.location.href; } catch (e) { document.documentElement.innerHTML = ""; } }

// ---- Settings (see README.md) ----
// Where sign-ups go: the Google Apps Script web app URL. Until it is set, the form says so instead of failing silently.
const ENDPOINT = "https://script.google.com/macros/s/AKfycbxHdsnal13aemM0TY9q9-XC2QKrVZQSOW1f_0dDlLeZuQCJOMs3L9LgKoj0UFtCmP0b/exec";
// Founding member checkout: the Stripe Payment Link for the $5 a month subscription ("Web Crawler: Founding Member").
// If this is ever not a buy.stripe.com link, nobody is sent to checkout: the button saves the contact
// (tier founding_sub_interest), counts the click and says checkout opens soon. Nobody is charged.
const FOUNDING_LINK = "https://buy.stripe.com/5kQeVd1cAbFOaNB7ARfMA03";
// Manage or cancel: the Stripe customer portal login link. Cancelling there takes effect at the end of the billing period.
// If it is not a billing.stripe.com/p/login link, the footer's "Manage or cancel your subscription" link stays hidden.
const MANAGE_LINK = "https://billing.stripe.com/p/login/4gMbJ17AYaBK8Ft8EVfMA00";
// Older one-time products. Not on the page any more; kept so their logic still works if a plan option comes back.
const STRIPE_LINK = "https://buy.stripe.com/aFa7sL1cAcJSg7V6wNfMA01";      // Crawler Kit, $50 one time
const INVESTOR_LINK = "https://buy.stripe.com/6oU6oHf3qdNWbRF08pfMA02";    // Investor Edition, $249 one time
const isStripeLink = s => /^https:\/\/buy\.stripe\.com\/[A-Za-z0-9_]+$/.test(s);
const isPortalLink = s => /^https:\/\/billing\.stripe\.com\/p\/login\/[A-Za-z0-9_]+$/.test(s);
// the paid tiers: checkout link, price on the button, what the Sheet's tier column gets, which terms box shows
const PAID = {
  // founding member, $5 a month. Until FOUNDING_LINK is pasted it is a "soon" tier (soonSheet, no checkout)
  sub: {link: FOUNDING_LINK, price: "$5/mo", sheet: "founding_sub_checkout_started", soonSheet: "founding_sub_interest",
    terms: "terms-sub", soonBtn: "Save my founding spot · $5/mo"},
  founding: {link: STRIPE_LINK, price: "$50", sheet: "founding_checkout_started"},
  investor: {link: INVESTOR_LINK, price: "$249", sheet: "investor_checkout_started"}
};
const RENEW_TEXT = "$5/month, renews monthly until you cancel. Cancel anytime online in one click.";
const CONSENT_TEXT = "I agree to get emails from BMG Capital about the Crawler at the address above, and texts at the number above if I gave one, including by automated means. Up to 4 msgs/month. Consent is not a condition of purchase. Msg & data rates may apply. Reply STOP to opt out, HELP for help.";
const AGE_TEXT = {free: "I'm 18 or older and agree to the Terms.",
  sub: "I'm 18 or older and agree to the Terms, including the auto-renewal: " + RENEW_TEXT};

// ?preview=1: a look-only copy that never writes to the Sheet or opens Stripe
const LOCAL = new URLSearchParams(location.search).get("preview") === "1";
document.getElementById("yr").textContent = new Date().getFullYear();
const $ = id => document.getElementById(id);
const form = $("wl");
if (isPortalLink(MANAGE_LINK)) { $("manage").href = MANAGE_LINK; $("manage").hidden = false; }

// ---- counts, not tracking: how many people the page reached and how far they got (the Sheet's Visits tab).
// Each event sends only its name and the ?src= tag. No phone, email, cookie, IP or device id; each counts once per page load.
const SRC = (new URLSearchParams(location.search).get("src") || (document.referrer ? (() => { try { return new URL(document.referrer).hostname; } catch (e) { return "direct"; } })() : "direct")).slice(0, 40);
const sentEv = {};
function ev(name){
  if (!ENDPOINT || LOCAL || sentEv[name]) return; sentEv[name] = 1;
  const body = new URLSearchParams({ev: name, source: SRC});
  try { if (navigator.sendBeacon && navigator.sendBeacon(ENDPOINT, body)) return; } catch (e) {}
  fetch(ENDPOINT, {method: "POST", mode: "no-cors", keepalive: true, headers: {"Content-Type": "application/x-www-form-urlencoded"}, body}).catch(() => {});
}
ev("visit");
if ("IntersectionObserver" in window) {
  const seen = new Map(), io = new IntersectionObserver(es => es.forEach(x => {
    const name = x.target.dataset.ev;
    if (x.isIntersecting) seen.set(name, setTimeout(() => { ev(name); io.unobserve(x.target); }, name === "form" ? 600 : 3000));   // a clip counts as seen after 3 s on screen
    else clearTimeout(seen.get(name));
  }), {threshold: 0.5});
  [["crawl", "crawl"], ["join", "form"]].forEach(([id, name]) => { const el = $(id); if (el) { el.dataset.ev = name; io.observe(el); } });
}

// phones: the pinned "Join" button shows from the first screen and goes away once the sign-up card is on screen
(() => {
  const cta = $("cta"), card = $("join"); if (!cta || !card) return;
  let queued = false;
  const draw = () => { queued = false; cta.classList.toggle("off", card.getBoundingClientRect().top < innerHeight - 90); };
  const ask = () => { if (!queued) { queued = true; requestAnimationFrame(draw); } };
  addEventListener("scroll", ask, {passive: true}); addEventListener("resize", ask); draw();
  cta.addEventListener("click", e => { e.preventDefault(); pickPlan("sub"); });
})();

// the button, the renewal terms and the 18+ box follow the choice
const tier = () => (form.querySelector("input[name=tier]:checked") || {}).value || "waitlist";
let ageKind = null;
function drawTier(){
  const t = PAID[tier()], btn = $("go");
  document.querySelectorAll("#wl .terms").forEach(el => el.classList.toggle("on", !!t && el.id === t.terms));
  btn.classList.toggle("paid", !!t);
  btn.textContent = !t ? "Join the waitlist" : t.soonSheet && !isStripeLink(t.link) ? t.soonBtn : "Continue to payment · " + t.price;
  // the 18+ box names the auto-renewal for the subscription. Switching to it unticks the box, so agreeing to renew is always its own tick.
  const kind = t && t.terms === "terms-sub" ? "sub" : "free";
  if (kind !== ageKind) {
    if (ageKind && kind === "sub") $("age").checked = false;
    ageKind = kind;
    $("age-text").innerHTML = kind === "sub"
      ? '<b>I\'m 18 or older</b> and agree to the <a href="terms.html">Terms</a>, including the auto-renewal: $5/month until I cancel.'
      : '<b>I\'m 18 or older</b> and agree to the <a href="terms.html">Terms</a>.';
  }
  $("stocks").required = !!t;
}
form.addEventListener("change", e => { if (e.target.name === "tier") drawTier(); });
drawTier();

// every plan button, the nav's "Join" and the pinned button: pick that plan and glide down to the form
function pickPlan(plan){
  const r = form.querySelector(`input[name=tier][value="${plan}"]`); if (!r) return;
  r.checked = true; drawTier();
  $("join").scrollIntoView({behavior: "smooth", block: "start"});
  const opt = r.closest(".opt"); opt.classList.remove("flash"); void opt.offsetWidth; opt.classList.add("flash");
}
document.addEventListener("click", e => {
  const a = e.target.closest("[data-plan]"); if (!a) return;
  e.preventDefault(); pickPlan(a.dataset.plan);
});
// phones: each pair of app screens shows Free or Paid, one at a time
document.querySelectorAll(".pair .seg button").forEach(b => b.addEventListener("click", () => {
  const pair = b.closest(".pair"); pair.dataset.show = b.dataset.show;
  pair.querySelectorAll(".seg button").forEach(x => x.setAttribute("aria-pressed", String(x === b)));
}));
// the header gets a hairline once the page scrolls under it
(() => { const h = document.querySelector("header"); if (!h) return;
  const draw = () => h.classList.toggle("stuck", scrollY > 8); addEventListener("scroll", draw, {passive: true}); draw(); })();

// US numbers: (555) 123-4567 as you type; stored as +15551234567. The phone is optional.
function digits(s){ return (s || "").replace(/\D/g, ""); }
function e164(raw){
  let d = digits(raw);
  if (/^\+/.test(raw.trim()) && !raw.trim().startsWith("+1")) return d.length >= 8 && d.length <= 15 ? "+" + d : null;   // non-US with country code
  if (d.length === 11 && d[0] === "1") d = d.slice(1);
  return d.length === 10 && /^[2-9]\d{2}[2-9]/.test(d) ? "+1" + d : null;
}
$("phone").addEventListener("input", e => {
  const v = e.target.value; if (v.trim().startsWith("+") && !v.trim().startsWith("+1")) return;
  let d = digits(v); if (d.length === 11 && d[0] === "1") d = d.slice(1); d = d.slice(0, 10);
  e.target.value = d.length > 6 ? `(${d.slice(0,3)}) ${d.slice(3,6)}-${d.slice(6)}` : d.length > 3 ? `(${d.slice(0,3)}) ${d.slice(3)}` : d;
  e.target.classList.remove("bad"); $("phone-hint").textContent = "";
});
$("email").addEventListener("input", e => { e.target.classList.remove("bad"); $("email-hint").textContent = ""; });
$("stocks").addEventListener("input", e => { e.target.classList.remove("bad"); $("stocks-hint").textContent = ""; });
const okEmail = s => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s.trim());
// "nvda, aapl msft" -> ["NVDA","AAPL","MSFT"]; null if any piece is not a ticker or there are more than 10
function tickers(raw){
  const t = [...new Set((raw || "").toUpperCase().replace(/\$/g, "").split(/[\s,;]+/).filter(Boolean))];
  return t.length <= 10 && t.every(x => /^[A-Z][A-Z0-9]{0,5}([.-][A-Z0-9]{1,2})?$/.test(x)) ? t : null;
}

form.addEventListener("submit", async e => {
  e.preventDefault();
  $("formerr").textContent = "";
  const t = PAID[tier()], paid = !!t;
  const rawPhone = $("phone").value.trim(), phone = rawPhone ? e164(rawPhone) : "", email = $("email").value.trim().toLowerCase();
  const stocks = tickers($("stocks").value);
  let bad = false;
  if (!okEmail(email)){ $("email").classList.add("bad"); $("email-hint").textContent = "Enter a valid email."; bad = true; }
  if (!stocks){ $("stocks").classList.add("bad"); $("stocks-hint").textContent = "Up to 10 tickers, like NVDA, AAPL."; bad = true; }
  else if (paid && !stocks.length){ $("stocks").classList.add("bad"); $("stocks-hint").textContent = "Add at least one stock for your weekly email."; bad = true; }
  if (phone === null){ $("phone").classList.add("bad"); $("phone-hint").textContent = "Enter a 10-digit US number, or +country code. Or leave it blank."; bad = true; }
  if (!$("age").checked){ $("formerr").textContent = paid ? "Tick the box to confirm you're 18+ and agree to the Terms and the auto-renewal." : "Tick the box to confirm you're 18 or older."; bad = true; }
  else if (!$("consent").checked){ $("formerr").textContent = "Tick the box to agree to emails."; bad = true; }
  if (bad) return;
  if ($("company").value) { showDone(); return; }   // a bot filled the hidden field
  if (!ENDPOINT){ $("formerr").textContent = "Sign-ups aren't connected yet."; return; }
  const open = paid && isStripeLink(t.link), soon = paid && !open && !!t.soonSheet;   // soon: before the Stripe link is pasted
  if (LOCAL){ $("formerr").textContent = open ? `Preview: nothing saved. The live page would open the ${t.price} Stripe checkout here.` : ""; if (!open) showDone(soon); return; }
  if (paid && !open && !soon){ $("formerr").textContent = "That option isn't open yet. Join the free waitlist for now."; return; }

  const body = new URLSearchParams({
    phone, email, stocks: stocks.join(" "),
    tier: open ? t.sheet : soon ? t.soonSheet : "waitlist",
    consent: "yes", age: "18+",
    // what they ticked, word for word: the 18+ and terms box (with the renewal terms for the subscription) and the messages box
    consent_text: (t && t.terms === "terms-sub" ? AGE_TEXT.sub : AGE_TEXT.free) + " | " + CONSENT_TEXT,
    source: SRC,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || ""
  });
  const btn = $("go"); btn.disabled = true; btn.textContent = open ? "Opening checkout..." : soon ? "Saving your spot..." : "Joining...";
  try {
    // the contact is saved first, so someone who leaves checkout is still on the list.
    // Apps Script answers with a redirect that browsers block for reading; no-cors still delivers the row
    await fetch(ENDPOINT, {method: "POST", mode: "no-cors", headers: {"Content-Type": "application/x-www-form-urlencoded"}, body});
    ev(paid ? "checkout" : "join");
    if (open) {
      // no email or phone in the address: Stripe asks for the email itself, and the Sheet's Paid tab matches buyers by email
      location.href = t.link;
      return;
    }
    showDone(soon);
  } catch (err) {
    $("formerr").textContent = "Couldn't reach the server. Check your connection and try again.";
    btn.disabled = false; drawTier();
  }
});
function showDone(soon){
  if (soon) { $("done-h").textContent = "Your founding spot is saved.";
    $("done-p").textContent = "Checkout isn't open yet, and you have not been charged. We'll email you the link the day it opens."; }
  $("formwrap").style.display = "none"; $("done").classList.add("on");
}

// The clip (the Crawler reading a filing). The page ships it as its poster image; this swaps in the moving version.
// iPhone and iPad: every browser there is WebKit, including the TikTok and Instagram in-app browsers, and those
// in-app browsers throw any playing <video> into the full-screen player (closing it just reopens it). So on iOS
// there is no <video> at all: the clip is an <img> whose source is the MP4, which WebKit plays like a GIF (muted,
// looping, inline, nothing to tap). If that image fails, an animated WebP.
// Everywhere else: a muted looping <video>. If it has not started after 4 s on screen (an in-app browser that
// blocks autoplay), or anything takes it full screen, the animated WebP replaces it.
const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const hasIO = "IntersectionObserver" in window;
// phones (the same width as the CSS rule that makes the tour's frame 9:16) play the tall 9:16 tour; wider screens the 16:9 one
if (matchMedia("(max-width: 760px)").matches) document.querySelectorAll("img[data-mp4-tall]").forEach(el => {
  el.dataset.mp4 = el.dataset.mp4Tall; el.dataset.webp = el.dataset.webpTall; if (el.dataset.posterTall) el.src = el.dataset.posterTall; });
const clips = Array.from(document.querySelectorAll("img[data-mp4]")).map(el => ({el, mp4: el.dataset.mp4, webp: el.dataset.webp, done: false}));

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
  ["loadedmetadata", "canplay"].forEach(ev => v.addEventListener(ev, () => { if (visible() && v.paused) tryPlay(); }));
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

clips.forEach(c => {
  if (IOS) asImage(c, c.mp4, () => toWebp(c));
  else asVideo(c);
});
if (hasIO) {
  // watch the frames, which stay put while the clip inside them is swapped
  const frames = new Map(clips.map(c => [c.el.parentNode, c]));
  const io = new IntersectionObserver(es => es.forEach(e => { const c = frames.get(e.target); if (c) c.on = e.isIntersecting; }), {threshold: 0.25});
  frames.forEach((c, f) => io.observe(f));
}
