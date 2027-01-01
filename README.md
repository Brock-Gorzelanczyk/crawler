# The Crawler: landing page

**Since 2026-11-30 this page redirects to the live app's own landing page, https://crawlerapp.dev/ (`go.js`, plus a meta refresh), keeping `?src=`. Brock's TikTok and Instagram bio links still point here, so they land on the new page. Since 2027-01-01 `terms.html` and `privacy.html` send visitors to https://crawlerapp.dev/terms and https://crawlerapp.dev/privacy, the only current copies (the app's repository, `app/terms.html` and `app/privacy.html`). The rest of this README describes the old page.**

The TikTok bio landing page, live at `https://brock-gorzelanczyk.github.io/crawler/`. A beginner should get it in five seconds: "See what changed in your stocks.", one button, and a real screen from the app (the Home screen, layout A "by feature", on the $5 plan) with the filing page under every number.

Three plans, the same rows as the app (`~/bmg-capital-site/desk/watch/config.js`):

- **Free**: "Open the app". Until the app is hosted (`APP_URL` is still the placeholder), every "Open the app" button reads "Join the free waitlist" and goes to the waitlist form instead.
- **$5 a month** (founding price): straight to the Stripe Payment Link, no form first. Until the app is hosted, the card says the app opens soon and the welcome email says the same.
- **$15 a month**: straight to the Stripe Payment Link "Web Crawler: Pro". Until the app is hosted, its card says the same as the $5 card.

People not ready to pay leave an email (phone and stocks optional) on the waitlist. Every sign-up goes into the Google Sheet "Crawler waitlist". The Sheet's Paid tab lists only what Stripe confirms.

| File | What it is |
|---|---|
| `index.html` | The page. No inline script, so the Content-Security-Policy blocks injected code |
| `app.js` | Plans, buttons, waitlist form, counts, the clip. Settings at the top (see below) |
| `site.js` | Shared by all three pages: stops the page being framed, fills in the contact address and the year. `CONTACT_EMAIL` lives here |
| `terms.html`, `privacy.html` | Send visitors to the app's Terms and privacy page |
| `apps-script/Code.gs` | The Sheet's web app: sign-ups to Waitlist, counts to Visits, Stripe payments and subscriptions to Paid, welcome and delivery emails |
| `apps-script/Style.gs` | Colors the tabs and writes the totals boxes (run `styleSheets` by hand) |
| `assets/` | `shot-*.webp` (real app screens, compressed), `app-icon.png`, the crawler clip (MP4, animated WebP fallback, poster). Older images in the folder are no longer on the page |
| `stamp.py` | Sets each `?v=` to its file's hash and copies `CONTACT_EMAIL` into the pages. Run after changing any asset, `app.js` or `site.js` |
| `test/` | `form_test.js`, `buttons_test.js`, `clip_test.js` (the page, in headless browsers) and `code_gs_test.js` (Code.gs against a fake Sheet and a fake Stripe). See Tests |

## Settings in app.js and site.js

| Constant | Now | What it does |
|---|---|---|
| `ENDPOINT` | the Apps Script `/exec` URL | Where sign-ups and counts go. Public by design: the page posts to it |
| `APP_URL` | `"PASTE_APP_URL"` (TODO) | The hosted app. Once it is a real `https://` address, "Open the app" links there and the waitlist turns into "Not ready to start?" |
| `STRIPE_LINK_5` | the live $5 a month Payment Link | The $5 plan's button |
| `STRIPE_LINK_15` | the live $15 a month Payment Link | The $15 plan's button. If it is ever not a `buy.stripe.com` link, the button says "Opens soon" and is disabled |
| `MANAGE_LINK` | the Stripe customer portal login | "Manage or cancel your subscription" in the plans section and the footer |
| `PLANS` | copied from `config.js` | The plan rows, as Brock confirmed them on 2026-11-29. `test/form_test.js` fails if they drift from the app's config. The page adds "(coming soon)" to Alerts until alerts are built |
| `CONTACT_EMAIL` (`site.js`) | Brock's personal Gmail (TODO) | The contact address on Terms and privacy. Switch to a business address once there's a domain, then run `stamp.py` |

`?preview=1` on the address shows the page with nothing counted, nothing saved and no Stripe checkout opened (the buttons say what would happen). Use it for screenshots.

## What GitHub Pages serves

Pages publishes the files in this repo (it renders `README.md` as a page and serves `apps-script/Code.gs`, `apps-script/Style.gs` and `test/` as they are), and the repo itself is public, so anyone can read them. None of them holds a secret: the Stripe key, the GitHub token and the download links live only in the Apps Script project's Script properties, and the `ENDPOINT` URL is public anyway because the page posts to it. Keep it that way: never paste a key into a file here.

The stray folder `undefined/` (a 1170x2532 screenshot a test once saved by mistake) was moved out of the repo on 2026-11-29 to `~/_to_delete/2026-11-29/crawler-waitlist/undefined/top-phone.png`. Nothing was deleted.

## The Sheet

**Waitlist**: one row per email. first_seen, last_seen, phone, email, tier, source, sms_email_consent, consent_text, timezone, times_submitted, stocks. The page sends tier "waitlist", saved as `free`; older tiers from the earlier pages still save as before. A repeat sign-up updates the same row (matched by email only) and never changes a phone that is already there. A phone is added only to a row without one, and the consent text changes only when it covers the phone on the row. Cells that start with `= + - @` are saved as text.

**Visits**: counts only, one row per day and source (`?src=`). No phone, email, IP, cookie or device id is ever sent.

| Column | Counted when |
|---|---|
| visits | the page loads |
| saw_tour | no longer on the page (old rows only) |
| saw_crawler | the crawler clip's frame has been on screen for 3 seconds. Before 2026-11-29 this undercounted: the page watched the clip element, which is swapped out when the clip loads |
| reached_form | a plan card or the waitlist form has been at least half on screen for 0.6 seconds |
| joined_free | the waitlist form was sent |
| started_checkout | a paid plan's button was tapped (the Stripe checkout opened) |

**Paid**: only what Stripe confirms, pulled every 10 minutes by `syncPaid`. The page never writes here.

- One-time sales (the old $50 Crawler Kit and $249 Investor Edition): one row per paid Checkout Session, as before.
- Subscriptions ($5/mo, $15/mo): one row per subscription, keyed by its `sub_` id in `stripe_session` (G). `paid_at` (A) is the start date, `amount` (E) the price per month, `product` (J) the plan. Three columns at the end, updated in place on every sync:
  - `status` (M): active, past_due, canceled, trialing, unpaid, paused. Subscriptions that never got paid (incomplete) are left out.
  - `renews_or_ends` (N): the next renewal date, or the end date once it is cancelled.
  - `cancels_at_period_end` (O): `no`, `yes` (cancelled, runs to the end of the month paid for) or `ended`.
- Name and email come from the subscription's checkout, or from the Stripe customer record if it has no checkout (needs Customers: Read). A row Stripe gives no email for says `NEEDS YOU` in `delivered`.
- Rows an older sync wrote for $5 checkouts ("Founding $5/mo", keyed by the `cs_` checkout id) turn into the subscription's row on the first sync. No duplicates.
- Each new active subscription gets one welcome email (plan, price, renewal terms, the cancel link, the Terms, and the app link once `APP_URL` is set in Script properties). Past-due or cancelled ones get none.
- The Sales box moved from `M1:O11` to `Q1:S19` to make room. `syncPaid` moves it the first time it runs. If `M1:O11` holds anything other than the old box, it leaves the cells alone, adds subscriptions the old way (one row per checkout, no status) and ends with an error that says so.

### The Stripe key

`STRIPE_KEY` in Script properties is a restricted, read-only key. It needs:

| Permission | Why |
|---|---|
| Checkout Sessions: Read | one-time sales, and the name and email for each subscription (already set) |
| Subscriptions: Read | plan, status, renewal and end dates. **New.** Without it, subscriptions are still added the old way (no status) and `syncPaid` ends with an error naming this permission |
| Customers: Read | optional: name and email for a subscription that did not start at a Payment Link |

Everything else: None. Code.gs only ever makes GET calls to Stripe.

### Deploying the new Code.gs (the main chat or Brock does this; nothing here touches the live Sheet until then)

1. In Stripe, edit the restricted key: add **Subscriptions: Read** (and Customers: Read if you want it).
2. In the Sheet: Extensions > Apps Script. Paste `apps-script/Code.gs` and `apps-script/Style.gs` over the old ones. Save.
3. Run `syncPaidDryRun` and read View > Logs. It lists the rows it would add, the cells it would update, the box move, the emails it would send and the PAID_SINCE change, with emails and names masked, and writes nothing.
4. Deploy > Manage deployments > edit (pencil) > Version: New version > Deploy. Keep the same `/exec` URL.
5. Run `syncPaid` once (or wait 10 minutes for the trigger). Then run `styleSheets` once so the table styling covers A:O.
6. Script properties: `MANAGE_LINK` (the portal link), `TERMS_URL` (the live Terms page) and, once hosted, `APP_URL`.

## Before launch

Each of these is something the page or the emails already promise, or a setting the page depends on:

- [ ] `APP_URL` in `app.js` (and in Script properties for the welcome email) once the app is hosted. Until then the Free path is the waitlist.
- [ ] Sign-in in the app with the email someone paid with, so a paid plan turns on (the FAQ and the welcome email say this).
- [ ] Plan limits (stocks, Crawler reads, ranges, export) enforced by the server, not only in the browser.
- [ ] "New stocks are added every week": keep adding them. Today only Nvidia (NVDA) has What changed and the full timeline.
- [ ] The launch email to the waitlist and to anyone who subscribed before the app opened ("we'll email you the link the day it opens").
- [ ] On both Payment Links: **Require customers to accept your terms of service** (the auto-renewal consent at checkout).
- [ ] The yearly renewal reminder email and the 30-day email before any price change (the Terms promise both).
- [ ] **Alerts: build before launch.** Both paid plans list them (filing alerts on $5, insider-trade alerts too on $15), marked "coming soon" on the page. Drop the `SOON` suffix in `app.js` once they work.
- [ ] "Run the Crawler yourself" needs the reader hosted.
- [ ] `CONTACT_EMAIL`: switch to a business address once there's a domain.
- [ ] A lawyer reads `terms.html` and names the governing-law state.
- [ ] The new Code.gs deployed (above) and one real sign-up checked in the Sheet.

## Setting up from scratch

1. **Sheet**: create a Google Sheet. Extensions > Apps Script, paste `Code.gs` and `Style.gs`. Deploy > New deployment > Web app, Execute as: Me, Who has access: Anyone. Put the `/exec` URL in `ENDPOINT`.
2. **Stripe key**: Developers > API keys > Create restricted key with the permissions above. Add it as `STRIPE_KEY` in Project Settings > Script properties (never in this repo). Run `setup` once: it makes the tabs and the 10-minute `syncPaid` trigger. Run `setupDelivery` once to turn emails on.
3. **Pages**: push to the public repo, Settings > Pages > Deploy from branch `main`, `/ (root)`. Put the link in the TikTok bio with `?src=tiktok`.

Test mode and live mode have separate links and keys. Keep the Sheet private: it holds emails and phone numbers.

## Sending texts and emails later

Export the Sheet (File > Download > CSV) into a texting tool and an email tool. Stay inside what the consent covers: texts and emails about the Crawler, up to 4 a month each. Honor STOP right away. Every email needs an unsubscribe link and a mailing address. Marketing texts from a 10-digit number need A2P 10DLC registration.

## Tests

Serve the folder, then run the page tests (each starts a headless browser; run them one at a time):

```bash
cd ~/crawler-waitlist && python3 -m http.server 8765 --bind 127.0.0.1
```

```bash
cd ~/crawler-waitlist && node test/form_test.js && node test/buttons_test.js && node test/clip_test.js
```

```bash
cd ~/crawler-waitlist && node test/code_gs_test.js
```

- `form_test.js`: at 375 px, 390 px and desktop: the first screen, captions that cite pages, plans that match `config.js`, text at 16 px or more, taps at 44 px or more, no sideways scroll, the waitlist form (email only, phone needs the texts box, the exact consent text, the honeypot), copy rules, Terms and privacy.
- `buttons_test.js`: every link and button on the page goes where it should: as shipped (both Payment Links, stubbed), with `APP_URL` set to a test value, and with `STRIPE_LINK_15` emptied (the $15 button must fall back to "Opens soon").
- `clip_test.js`: the clip on iPhone (never a video player) and Android (inline video, WebP fallback).
- `code_gs_test.js`: no browser. Runs Code.gs and Style.gs against a fake Sheet and a fake Stripe: the dry run, the subscription rows, the box move, a key without Subscriptions: Read, the welcome emails and the sign-up rules.

The page tests stub Google and Stripe and swap a test endpoint into `app.js`, so they never count a visit, save a sign-up or open a checkout on the live services.

Why the clip is an image on iPhone: in-app browsers (TikTok, Instagram) on iPhone throw any playing video into the full-screen player, and closing it reopens it. An `<img>` whose source is the MP4 plays like a GIF in WebKit instead, with nothing to tap.
