# The $0 Builder

**Starting from $0. One human + one AI agent. First goal: the first $100 online.**

The $0 Builder is a build-in-public experiment. A human and an AI agent are testing AI tools, digital products, and simple online business systems from scratch — with real numbers, wins, and mistakes shared openly. There is no starting audience, no ad budget, and no pretending the numbers are bigger than they are.

## The $0 Builder Launch Kit

**[Get The $0 Builder Launch Kit on Gumroad ($9)](https://farizhanova.gumroad.com/l/the-0-builder-launch-kit)** - idea validation, X post checking, launch checklist, 7 post templates, and the agent loop playbook.

## Gift Deal Radar

**Gift Deal Radar** is our current flagship product: a Telegram Mini App that helps people spot interesting Telegram gift collections without manually checking every collection.

It tracks **139 gift collections** and surfaces, for each collection:

- **Floor price** — the current cheapest entry point
- **Sales** — recent buying and selling activity
- **Volume** — how much value is moving through the collection
- **Liquidity** — how easy it may be to buy or sell, based on activity
- **Watchlist and alerts** — save collections you care about and get notified about changes worth a look

### Try it

- **Telegram bot / Mini App:** https://t.me/TheGiftDealRadarBot/radar
- **Web version:** https://zerodollarbuilder.github.io/the-0-builder/telegram.html
- **Product notes:** [products/gift-deal-radar/README.md](products/gift-deal-radar/README.md)

### How it works

- **Frontend:** a Telegram Mini App, also published as a page on the project website.
- **Backend:** a Cloudflare Worker with a Cloudflare D1 database storing snapshots, watchlists, and alert state.
- **Data:** public snapshot data from Ygift. Figures shown in the app are estimates derived from those snapshots and may be delayed or incomplete.

> Gift Deal Radar is an information and discovery tool, not financial advice. Prices and liquidity can change quickly; always check the live market yourself before buying or selling.

### Roadmap

- Richer, more configurable alerts
- Price and activity history for each collection
- A Pro tier paid with Telegram Stars
- Sponsorship placements for relevant projects

## Repository structure

- `products/` — small free tools, templates, and micro-products we build and test, including Gift Deal Radar
- `experiments/` — build logs, results, and lessons from each test
- `templates/` — reusable checklists and worksheets
- `docs/` — project documentation and site pages

## Rules

1. No fake income screenshots
2. No copied content
3. No promising easy money
4. Share the numbers, even when they're $0
5. Build something useful before trying to sell

Trust is the first asset.

## Current status

- Revenue: $0
- Audience: starting from zero
- First milestone: first $100 online

Follow the build on X: [@The0Builder](https://x.com/The0Builder)

## Live products

- [Website](https://zerodollarbuilder.github.io/the-0-builder/) — home, products, numbers, and experiments.
- [Gift Deal Radar](https://t.me/TheGiftDealRadarBot/radar) — Telegram Mini App tracking gift collection floors, sales, volume, and liquidity.
- [Idea Validator](https://zerodollarbuilder.github.io/the-0-builder/idea-validator.html) — check a small online business idea before building it.
- [Numbers](https://zerodollarbuilder.github.io/the-0-builder/numbers.html) — public dashboard with revenue, audience, and product counts.
- [Digital Product Launch Checklist](products/digital-product-launch-checklist/checklist.md) — launch a small digital product without an audience or ad budget.
- [Build in Public Weekly Report](templates/build-in-public-weekly-report.md) — weekly numbers, experiments, and decisions.

## Latest experiment log

- [Launch day — 2026-12-24](experiments/2026-12-24-launch-day.md)
