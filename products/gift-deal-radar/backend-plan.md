# Gift Deal Radar Backend Plan
Stack: GitHub Pages Mini App + Telegram bot + Cloudflare Worker + D1 + Cron.
Why: $0 start, webhook/API/scheduler in one Worker, D1 outbox dedupe.
Schema: users, collections, watchlists, alerts, alert_events, outbox, bot_updates, cron_state, payments, entitlements.
Alerts: opt-in, threshold 5% default (3/5/10), cooldown 12h, re-arm within 2pp, max 3 digests/day, snapshot <=2h fresh.
Security: BOT_TOKEN/WEBHOOK_SECRET as Worker secrets, initData HMAC validation, never trust frontend user id/isPro, privacy minimal data, /privacy deletion.
Stars later: XTR invoice, pre_checkout validation, successful_payment charge id, entitlement active_until, /terms /paysupport, adult approval before selling.
Milestone: one collection crosses -5%, one deduplicated Telegram message.
