# The Crawler: founding member page

The TikTok bio landing page. Pitch: "See why your stock moved, with the receipts." A visitor leaves an email, the stocks they follow and (optionally) a phone number, then picks one:

- **Founding member ($5 a month)**: a weekly email of what changed in their stocks' SEC filings, with the page for every figure, plus the app when it opens. Price locked for founding members, cancel anytime. Saved on the Waitlist tab as "founding $5/mo (checkout started)", then sent to the Stripe subscription checkout. Until `FOUNDING_LINK` is pasted, nobody is sent to checkout: the row says "founding $5/mo (link not live yet)" and the page tells them they have not been charged.
- **Join the waitlist (free)**: saved as `free`.

Every contact goes into a Google Sheet you own, so someone who opens checkout and leaves is still on the list. The page also shows Free vs Paid (the app's plans when it opens) and four prototype screens.

| File | What it is |
|---|---|
| `index.html` | The page (no inline script, so the Content-Security-Policy can block injected code) |
| `app.js` | The form logic. Settings at the top: `ENDPOINT`, `FOUNDING_LINK` ($5/mo Payment Link), `MANAGE_LINK` (Stripe customer portal; shows "Manage or cancel" in the footer). `STRIPE_LINK` and `INVESTOR_LINK` (the old one-time kits) still work but have no option on the page |
| `terms.html` | Terms, plain English. Marked "Draft, to be reviewed by a lawyer before launch." |
| `privacy.html` | Privacy notice the form links to. Contact: your Gmail |
| `apps-script/Code.gs` | Saves sign-ups to the Waitlist tab (one row per person, with their tickers) and pulls Stripe-confirmed payments into the Paid tab; emails each new founding member a welcome with the renewal terms and cancel link |
| `apps-script/Style.gs` | Colors the tabs and writes the totals boxes |
| `assets/` | The crawler clip (MP4, animated WebP fallback, poster) and the four app screens (`app-*.webp`). The brain-tour files are no longer on the page |
| `stamp.py` | Sets each `?v=` in `index.html` to its file's hash. Run after changing any asset or `app.js` |
| `test/clip_test.js` | The clip on phones: iPhone (WebKit) never gets a video player, Android falls back to WebP |
| `test/form_test.js` | End-to-end check of the page, the form, Terms and privacy (phone at 375px and desktop) |

## Founding subscription: what Brock does (the code is ready)

**Stripe**
1. Product catalog > Add product: "Crawler founding member", **$5, recurring monthly**.
2. Settings > Public details: add the Terms URL (`.../terms.html`) and privacy URL.
3. Payment Links > New, using that product. Turn on **Require customers to accept your terms of service** (the auto-renew consent at checkout). Turn on Stripe Tax if you use it.
4. Paste the link into `app.js`: `const FOUNDING_LINK = "https://buy.stripe.com/...";`
5. Settings > Billing > **Customer portal**: turn on "cancel subscriptions" (cancel at end of period), activate the login link, and paste it into `app.js` as `MANAGE_LINK`. This is the one-click online cancel the page promises.
6. Settings > Emails: turn on receipts for successful payments.

**Apps Script** (in the Sheet's Extensions > Apps Script; nothing here touches the live Sheet until you do it)
1. Paste the new `apps-script/Code.gs` and `apps-script/Style.gs` over the old ones. Save.
2. **Deploy > Manage deployments > edit (pencil) > Version: New version > Deploy.** Keep the same `/exec` URL. Without this the live form still runs the old code, which rejects sign-ups without a phone number.
3. Project Settings > Script properties: add `MANAGE_LINK` = the customer portal link, and `TERMS_URL` = the live Terms page URL. The restricted `STRIPE_KEY` needs no change (Checkout Sessions: Read covers subscription checkouts).
4. Run `styleSheets` once if you want the boxes redrawn (Waitlist gets a `stocks` column at K, Paid a `customer` column at L and a "Founding $5/mo" row in the Sales box). The headers update themselves on the next sign-up or sync either way.
5. Founding welcome emails only go out once delivery is on (`setupDelivery`, already run if the Kit delivery is live).

What the Sheet does not track: monthly renewals and cancellations (they are not Checkout Sessions). See them in Stripe > Subscriptions. Still to set up outside this repo: the yearly renewal reminder email (California), and a 30-day email before any price change.

## Setup (about 15 minutes, once)

### 1. The Google Sheet (where sign-ups land)

1. Create a new Google Sheet, for example "Crawler waitlist".
2. Open **Extensions > Apps Script**, delete what's there, and paste in all of `apps-script/Code.gs`. Save.
3. Click **Deploy > New deployment**. Pick type **Web app**.
   - Execute as: **Me**.
   - Who has access: **Anyone**.

   Click Deploy and allow access when Google asks.
4. Copy the **Web app URL** (it ends in `/exec`). In `app.js`, set `const ENDPOINT = "<that URL>";`.

Two tabs:
- **Waitlist**: first_seen, last_seen, phone, email, tier (free / started $100 checkout / paid), source, sms_email_consent, consent_text, page, timezone, times_submitted.
- **Paid**: paid_at, name, email, phone, amount, currency, stripe_session, payment_link, delivered. Only Stripe writes here (via `syncPaid`), so nobody can add themselves without paying. Mark `delivered` yourself after you email the crawler.

Keep the Sheet private (don't share it); it holds phone numbers.

### 2. Stripe (the old $50 one-time kit; not on the page now, see "Founding subscription" above)

1. In Stripe, go to **Product catalog > Add product**: "Web Crawler: Founding Access", $50, one-time.
2. Go to **Payment Links > New**, using that product.
   - Turn on **Collect customers' phone numbers**.
   - Under After payment, set a confirmation message that repeats the ship-by date.
3. Copy the link (`https://buy.stripe.com/...`). In `app.js`, set `const STRIPE_LINK = "<link>";`.
4. In `app.js`, `const DELIVERY = "within 24 hours";` is the delivery promise shown on the page. Change it only if you can keep the new promise.

To fill the Paid tab:
1. Stripe > Developers > API keys > **Create restricted key**. Name it "Crawler sheet". Set **Checkout Sessions: Read**, everything else None. Create it.
2. In the Apps Script project: **Project Settings > Script properties > Add**: `STRIPE_KEY` = that `rk_...` key. Save. The key lives only there, never in this repo.
3. In the editor, pick `setup` and click **Run** (allow access if asked). It makes both tabs and checks Stripe every 10 minutes.

Test mode and live mode have separate links and keys. When you go live, swap both.

### 3. Put it online (free, GitHub Pages)

1. Create a new **public** GitHub repo, e.g. `crawler`. Keep it separate from the vault and the site repos.
2. Push this folder to it. Then go to **Settings > Pages**, set **Deploy from branch**, pick `main` and `/ (root)`.
3. The page is live at `https://<your-username>.github.io/crawler/`. Put that link in your TikTok bio, ideally with `?src=tiktok` on the end so the Sheet's `source` column shows where sign-ups came from.

You can point a custom domain at it later.

## Sending texts and emails later

Export the Sheet (File > Download > CSV) and import it into a texting tool (e.g. SimpleTexting, Twilio) and an email tool (e.g. Mailchimp, Beehiiv).

- **US texting:** marketing texts from a regular 10-digit number need A2P 10DLC registration, which the texting tool walks you through.
- **What the consent covers:** texts and emails about the web crawler, up to 4 a month. Stay inside that.
- **Opt-outs:** honor STOP right away.
- **Every email:** needs an unsubscribe link and a mailing address.

## Before you launch

- [ ] `ENDPOINT`, the **live** `FOUNDING_LINK` and `MANAGE_LINK` set in `app.js`; live `STRIPE_KEY`, `MANAGE_LINK` and `TERMS_URL` in Script properties; Code.gs redeployed as a new version.
- [ ] A lawyer has read `terms.html` (and the governing-law state is named).
- [ ] Test rows deleted from the Waitlist tab.
- [ ] Contact email set in `privacy.html`.
- [ ] One real test sign-up on your phone shows up in the Sheet.
- [ ] One test payment in Stripe test mode, then switch the link to live mode.
- [ ] The generic crawler is built and ready to email, so every buyer gets it within the `DELIVERY` promise.

## Test

```bash
cd ~/crawler-waitlist && python3 -m http.server 8765 --bind 127.0.0.1
```

```bash
cd ~/crawler-waitlist && node test/form_test.js && node test/clip_test.js
```

Why the clips are images on iPhone: in-app browsers (TikTok, Instagram) on iPhone throw any playing video into the full-screen player, and closing it reopens it. An `<img>` whose source is the MP4 plays like a GIF in WebKit instead, with nothing to tap.
