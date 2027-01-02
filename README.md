# Leadgen

AI lead generation and customer care for local service businesses.
One agent answers across phone, social DMs, email, SMS and web chat, qualifies
the lead, books the job, and hands off to a human when it should.

## Architecture

    IG / FB / WA ─┐
    Email ────────┤                                   ┌─→ CRM sync
    Voice ────────┼─→ INGRESS ──→ canonical Message ──┤
    SMS ──────────┤   adapters         │              ├─→ Agent runtime ─→ EGRESS
    Webchat ──────┘                    ▼              └─→ Analytics        adapters
                              Identity resolution
                          (one contact across channels)

Nothing downstream of ingest knows which platform a message came from. Adding a
channel means writing one adapter; the agent, guardrails, inbox and reporting
are untouched.

| Path | What lives there |
|---|---|
| `src/server/db/schema.ts` | Multi-tenant schema: contacts, identities, conversations, leads, appointments, consent, audit |
| `src/server/core/identity.ts` | The contact graph — collapses an IG handle and a phone number into one person |
| `src/server/core/extract.ts` | Deterministic phone/email harvesting (never trust the model with identity) |
| `src/server/core/ingest.ts` | The one pipeline every inbound message flows through |
| `src/server/core/guardrails.ts` | Gate 1 (should the AI answer?) and Gate 2 (is this safe to send?) |
| `src/server/core/knowledge.ts` | Verified facts vs. prose — the anti-hallucination split |
| `src/server/agent/runtime.ts` | Manual agentic loop with per-tool audit rows |
| `src/server/agent/tools.ts` | Availability, booking, qualification, consent, escalation |
| `src/server/agent/providers/` | Ollama (free, local) and Claude (production) behind one interface |

## Running locally, free

Requires Colima (or Docker) and Ollama.

```bash
colima start
docker run -d --name leadgen-pg -e POSTGRES_PASSWORD=leadgen \
  -e POSTGRES_USER=leadgen -e POSTGRES_DB=leadgen \
  -p 5433:5432 pgvector/pgvector:pg17
ollama serve &
ollama pull llama3.1

npm install
cp .env.example .env
docker exec leadgen-pg psql -U leadgen -d leadgen -c 'CREATE EXTENSION IF NOT EXISTS vector'
npm run db:push   # should end with "Changes applied"; it exits 0 even when it fails
npm run seed
npm run smoke
```

`npm run smoke` drives a full conversation: a cold Instagram DM, a phone number
handed over mid-thread, a redelivered webhook, the same person phoning in, a
price question, and a legal escalation.

### Talking to it

```bash
npm run voice
```

Checks Ollama, pulls `llama3.2:3b` if it is missing (the voice model), also
builds the faster cache-friendly variant from `models/leadgen-llama3.2.Modelfile`,
confirms the model makes real tool calls and runs on the GPU, brings up
Postgres, seeds the demo tenant only if it is not there, and opens `/voice`.
`finetune/README.md` has the measured trade-off between the two and how a
LoRA fine-tune gets the speed without losing tool use. Use Chrome: the page uses its speech recognition.
On Apple Silicon Ollama runs on the GPU (Metal) by itself.
`npm run voice:check` re-runs just the model and database checks.

What changed in the voice agent and the local model, with every measurement:
[`CHANGES_REPORT.md`](CHANGES_REPORT.md). A fine-tuned voice adapter (built
with Llama) is in [`models/Llama-3.2-3B-Leadgen-Voice-LoRA`](models/Llama-3.2-3B-Leadgen-Voice-LoRA/).

## Switching to production quality

The local 8B model proves the plumbing but is not representative of reply
quality. Set a key and it switches:

```bash
ANTHROPIC_API_KEY=sk-ant-...   # or: LLM_PROVIDER=anthropic
```

## Getting leads in, answering them, and handing them on

Everything below is configured per business at **`/settings`** (behind
sign-in), and each piece has its own test suite that runs without a model
(`LLM_PROVIDER=scripted`) and without sending anything real.

| Feature | Where | What it does |
|---|---|---|
| **Lead intake** | `POST /api/leads?tenant=<slug>`, header `x-intake-key` | Web forms, Zapier, Google LSA, Angi, Thumbtack, Facebook lead ads. With no `source`, a `referrer` or `utmSource` from ChatGPT, Gemini, Claude, Perplexity or Copilot makes it an AI assistant lead. Every lead gets the agent's reply in seconds: by text if the form's consent wording names the business, covers texts and says consent isn't a condition of purchase; otherwise by email, or held for a person. The dashboard says exactly what the form's wording is missing. |
| **Website chat** | `<script src="…/widget.js" data-tenant="…">` | A chat bubble on the client's own site, answered by the same agent. Says it is an AI; a reply a person sends from the inbox reaches the visitor. Rate-limited per session and per IP; only the client's own sites may embed it. Demo: `/widget-demo.html`. |
| **Email** | SMTP out; inbound parse → `/api/webhooks/email?token=…` | Threaded replies, quoted text stripped, never answers an auto-reply (no AI ↔ out-of-office loops). |
| **STOP / opt-out** | every channel | STOP, UNSUBSCRIBE or "please stop texting me" is honoured by rule, before the agent sees it; on a call only an explicit "don't call me again" counts. |
| **Reminders** | automatic on every booking | Day before and same day (never outside 8am–8pm local), plus a written confirmation for bookings made on a call. Reply C to confirm, R to reschedule (a person finds the new time). |
| **Team alerts** | automatic on every handover | Texts staff: emergencies (gas smell, CO alarm) to whoever is on call at any hour; other handovers during opening hours; after-hours non-urgent ones wait for opening. Someone who smells gas is first told to leave and call 911. |
| **Conversation scoring** | `/dashboard`, `/inbox?view=attention` | Every conversation's outcome and what was missed: asked for a time and never offered one, price question dodged, reply stuck in review, handover nobody answered, and more, each with the line that raised it. |
| **CRM webhooks** | `/settings` → Send to your CRM | New leads, bookings, confirmations, reschedules, handovers and opt-outs POSTed as signed JSON (`x-leadgen-signature`, HMAC-SHA256, replay-proof) to a CRM, Zapier or Make. Retries with backoff. |
| **Lead sources and cost per booking** | `/dashboard`, spend in `/settings` | Booked rate, cost per lead and cost per booking for each source, AI assistants included; missed calls count as leads; paid sources with no bookings are flagged. |
| **Reactivation campaigns** | `/dashboard` → Start campaign | Messages the top dormant leads who agreed to hear from you, ranked by expected *incremental* value. Every campaign holds a random ~15% back first, so "Did it actually work?" can answer honestly. 10am–7pm only; a STOP after launch wins. |
| **Closing bookings** | `/dashboard` → How did these bookings go? | Done / No-show / Cancelled on past jobs. Done wins the lead and asks for a review three hours later. |
| **Quotes** | `/dashboard` → Open quotes | Record a quote you sent, then mark it accepted or declined; accepting sets the lead's estimated value. Once you turn follow-ups on, each open quote gets at most two messages, 3 and 10 days after it was sent, 10am–7pm and only with consent. They stop on any reply, decision, opt-out, expiry or booking. The AI never creates a quote or changes its amount. |
| **Morning summary** | email, 8am local | What happened in the last day and what needs the owner, with links. |
| **Calendar feed** | `/settings` → Bookings in your calendar | A private iCalendar link: every booking, with the customer's name and number, in Google, Apple or Outlook calendar. |
| **Google or Outlook calendar** | `/settings` → Google or Outlook calendar | Two-way. Bookings, reschedules and cancellations appear in the owner's main calendar within seconds; anything marked busy there stops being offered, and is checked again as a slot is booked. If the owner moves or deletes a booking there, it changes here too and the team is told which customer to ring; the customer is never told automatically. Needs Google or Microsoft keys (below) and `npm run worker`. |
| **Erasure** | `/inbox` → erase | Deletes everything about a person on request (UK GDPR Art. 17, CCPA, PIPEDA), and keeps a hashed do-not-contact entry so they're never contacted again. |
| **Set up a business** | `/setup` | For any local business: name, hours (breaks and late closing included), services, prices, how long each takes, what it doesn't do, how many customers at once, whether it goes to them, they come in (and where) or it is online, and who gets urgent messages. Prices are saved only after the owner confirms them. Ends with what is still missing before going live. |
| **Why people didn't book** | `/results/why` | Adds up what customers said when they didn't book, each with their own words. Found by rules, and anyone who gave no reason is counted as that, never guessed. |
| **Who is due back** | `/results/due` | Past customers later than usual for their next visit. "Usual" is measured from their own visits, or from how often other customers of the same business return for the same thing, and nobody is listed without one of those. Sends nothing. |
| **Change prices** | `/settings` → Services and prices | View, add, change and remove prices, and how long each service takes, after setup. Shows old and new, and any other text that still gives the old price, then saves once the owner confirms. The agent uses it from its next reply. |
| **Change hours and address** | `/settings` → Opening hours, Address | For each location. New hours affect only what is offered next: bookings already made stay, and the owner is told how many now fall outside. A street is optional, and isn't given out for a business nobody visits unless the owner agrees. |
| **Results** | `/results` | 30 days of what the AI won, to print for the owner. Estimates are labelled as estimates; campaign lift says "not enough data yet" when that's true. |
| **Find customers** | `/audience` | Plans who may buy, where to reach them and what to test, then moves the suggested budget towards what sells. It never runs ads or contacts anyone. Research: [`docs/AUDIENCE_RESEARCH.md`](docs/AUDIENCE_RESEARCH.md). |
| **Businesses to pitch** | `/prospects` | Ranks businesses that could become Leadgen customers, suggests an approach, and learns from recorded outcomes. `npm run prospects:import` loads the find-customers CSV. It never contacts anyone. Playbook: [`docs/OUTREACH_PLAYBOOK.md`](docs/OUTREACH_PLAYBOOK.md). |
| **Private demos** | `/demos` | Makes a private link (`/try/…`) where one business can chat with the AI set up as their own, from facts they publish. Labelled as a demo; prices, hours and phone numbers they never published are taken out by rule; nothing is booked, sent or alerted. Links last 14 days and 150 questions, and can be turned off or deleted. |
| **Public site** | `/`, `/privacy` | What Leadgen does, for a business owner, with a demo request form. Requests are saved first, then emailed to you if SMTP is set. Nothing automatic contacts the person. |
| **Replies to outreach** | `src/server/marketing/replies.ts`, `objections.ts` | Reads a reply: why not, when to write again, and whether to stop for good. Rules catch stops, threats and automatic replies; a model, when given one, judges the reason. Anything unclear waits for a person, and nobody is written to again before that. Keeps the list of reasons by trade. The page is `/admin/outreach`; nothing sends. |
| **Testing outreach wording** | `src/server/marketing/experiments.ts` | Compares versions of one part of an email by demos booked, by trade, and leaves one business in ten alone to measure against. A person approves every version. It names no winner before 30 finished businesses a side. Shown on `/admin/outreach`; nothing sends. |
| **Sign-in and accounts** | `/login`, `/settings` → Who can sign in | Each person has their own email and password and sees only the businesses they were invited to. Owners can do everything for theirs; staff get the dashboard, inbox and results. An owner makes a one-use link and sends it themself. `ADMIN_PASSWORD` is the operator's sign-in: every business, a switcher, new-password links, and the pages that belong to no one business (`/setup`, `/prospects`, `/demos`, `/voice`). Open in development; refused in production until `ADMIN_PASSWORD` is set. |
| **Billing** | `/billing` | Owners pay a monthly price for each location on Stripe's own pages, see what they pay and when, and change their card or cancel. Off until Stripe is set up (below). The last 30 days' conversations and calls are shown but not charged for. A failed payment shows a notice; the assistant keeps answering. |

### Taking payments

Someone with a Stripe account does this once per deployment. Do it all in
Stripe's test mode first, then again with the live key.

1. Create a product with one **monthly, flat** price for each currency you sell
   in. Each price is for one location. Put their ids in `STRIPE_PRICE_USD`,
   `STRIPE_PRICE_CAD` and `STRIPE_PRICE_GBP`; leave out any you don't use.
2. Put the secret key in `STRIPE_SECRET_KEY`.
3. Add a webhook to `APP_URL` + `/api/webhooks/stripe` for
   `checkout.session.completed`, `customer.subscription.*` and `invoice.*`, and
   put its signing secret in `STRIPE_WEBHOOK_SECRET`.
4. Turn on the customer portal, with changing quantities turned off. Choose
   what Stripe does after a card fails, and how tax is charged.
5. Optional: `BILLING_TRIAL_DAYS` gives each business free days, once.

`npm run doctor` says whether it is in test mode or live.

### Connecting Google Calendar

Someone with a Google account does this once per deployment, in
[Google Cloud Console](https://console.cloud.google.com/):

1. Create a project and enable the **Google Calendar API**.
2. Set up the OAuth consent screen: External, app name, support email, and a
   privacy policy on your own domain. Add one scope:
   `https://www.googleapis.com/auth/calendar.events.owned`.
3. Create an OAuth client of type **Web application** with the redirect address
   `<APP_URL>/settings/google/callback`, exactly, with https outside localhost.
4. Put `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and a new
   `TOKEN_ENCRYPTION_KEY` (`openssl rand -base64 32`) in `.env`, run
   `npm run db:push`, and restart the app and the worker.
5. While the app is in "Testing", add each owner as a test user; Google then
   ends their access after 7 days. Publish it and pass Google's verification
   before real customers use it.

### Connecting Outlook Calendar

The same for Microsoft accounts, work and personal. Someone with a Microsoft
account does this once per deployment, in the
[Microsoft Entra admin center](https://entra.microsoft.com/):

1. Register an application for accounts in any organisation **and** personal
   Microsoft accounts.
2. Add a **Web** redirect address: `<APP_URL>/settings/outlook/callback`.
3. Under API permissions, add the delegated Microsoft Graph permissions
   `Calendars.ReadWrite` and `offline_access`. Microsoft has no narrower one that
   can add bookings; only the main calendar is used.
4. Create a client secret. Put it in `MICROSOFT_CLIENT_SECRET` and the
   application's id in `MICROSOFT_CLIENT_ID`. `TOKEN_ENCRYPTION_KEY` is shared
   with Google. Then `npm run db:push`, and restart the app and the worker.
5. The secret runs out. Note the date: syncing stops for every Outlook owner
   until there is a new one. Nobody has to reconnect.

A company's own rules can stop its staff from approving apps; then its
administrator has to. This has been tested against a mock only. Microsoft's
reference doesn't say how it sends all-day events or deleted ones, so try those
two first with a real account.

### How calendar sync behaves

The worker reads each calendar every minute, 120 days ahead,
and keeps only busy times, never titles. Offering times reads that copy. Booking
asks the calendar directly for at most 0.8 seconds; if it is slow or down, the
booking goes ahead on the last known busy times, and a clash found later is
flagged on the dashboard and texted to the team. Only the main calendar is used.

### Setting them up

```bash
# .env
ADMIN_PASSWORD=...          # the operator's sign-in, required in production
SUPPRESSION_SECRET=...      # set once, never change (keys the erasure do-not-contact list)
SMTP_HOST=... EMAIL_FROM=... # email out; EMAIL_INBOUND_TOKEN=... for email in
TWILIO_ACCOUNT_SID=... TWILIO_AUTH_TOKEN=...   # texts, alerts, calls
```

`npm run doctor` lists what is set up, what isn't, and how to fix each.
`npm run demo:seed` builds a demo business ("Harbor Heating & Cooling") with a
day of activity through the real pipelines and sends nothing; view it with
`TENANT_SLUG=demo-hvac npm run dev`.

Then at `/settings`: add the team's mobiles (and who is on call), create an
intake key, paste the chat snippet on the website and list the site, and add
a CRM endpoint. Run `npm run worker` so reminders, alerts, webhooks, campaigns,
the morning summary and the nightly retrain go out.

## Commands

| Command | What it does |
|---|---|
| `npm run seed` | Create the demo HVAC tenant |
| `npm run smoke` | Drive a full cross-channel conversation end to end |
| `npm run eval` | Score the agent against the graded scenario set |
| `npm run learn:test` | Train on synthetic data and verify the model recovers a known rule |
| `bash scripts/fetch-data.sh` | Download the UCI dataset used by `train:real` |
| `npm run index` | Chunk + embed the knowledge base, test hybrid retrieval |
| `npm run memory:test` | Extract durable facts from messages, verify supersession |
| `npm run uplift:test` | Prove uplift ranking beats conversion ranking |
| `npm run worker` | Drain the job queue (follow-ups, reviews, training) |
| `npm run dev` | App on :3100 — `/voice` to talk to the agent |
| `npm run voice` | Check the local model + database, start the app, open `/voice` |
| `npm run eval -- --voice` | Every scenario as a phone call, through the streaming voice path |
| `npm run finetune:data` | Build the LoRA set (SGD + in-domain); see `finetune/README.md` |
| `npm run intake:test` | Lead intake, consent wording, STOP handling, SLA (no model, no sends) |
| `npm run reminders:test` | Reminder scheduling, sending hours, C/R replies, double-booking guard |
| `npm run alerts:test` | Gate 1 matching, safety replies, who gets alerted when |
| `npm run phone` | Real-time phone line on :3101 (needs `npm run stt` and `npm run tts`). Expose it with a second tunnel, `bash scripts/tunnel.sh 3101`, and set `PHONE_STREAM_URL` to that address as `wss://…`. Without it, calls use the slower `<Gather>` flow |
| `npm run browser -- "task"` | Agent that works in your own Chrome, asking before it acts. Set up first: `browser/README.md` |
| `npm run browser:test` / `browser:test:chrome` | Its approval rules and native host / the whole path in real Chrome |
| `npm run site:test` | Demo request validation, honeypot, rate limit, storage, no sends |
| `npm run demo-kit:test` | Private demos: only published facts, link limits, and no sends even with Twilio and SMTP set up |
| `npm run scoring:test` | Every missed-opportunity flag on its case and its look-alike |
| `npm run webchat:test` | Chat API, polling, rate limits, CORS |
| `npm run webhooks:test` | Signing, the private-network guard, delivery to a real receiver |
| `npm run email:test` | Email in and out through a real SMTP conversation |
| `npm run billing:test` | Payments against a mock Stripe: nobody is charged twice or a price they weren't shown, and what we say matches Stripe |
| `npm run accounts:test` | People's own sign-ins: invitations, guessing, and that nobody sees or changes a business they weren't given |
| `npm run auth:test` / `settings:test` | Sign-in, middleware, and every settings rule |
| `npm run calendar-sync:test` | Google Calendar both ways against a mock Google: connecting, busy times, retries, outages, lost access |
| `npm run outlook-sync:test` | What differs in Outlook, against a mock Microsoft: its own event ids, lost answers, deleted and all-day events, changing accounts |
| `npm run erasure:test` / `campaigns:test` / `outcomes:test` / `digest:test` | Erasure, campaigns with holdouts, closing jobs, the morning summary |
| `npm run quotes:test` | Quotes: exact money, tenant isolation, double clicks, and every reason a follow-up stops |
| `npm test` | Typecheck plus every suite below; non-zero exit on any failure |
| `npm run imports:test` | Loads every entry point first, each in a fresh process (catches import cycles) |

## Status

**Proven end to end:** ingest, cross-channel identity resolution, threading,
webhook idempotency, the agent loop with 8 tools, both guardrail gates, lead
capture, booking, consent capture, escalation, the audit trail, hierarchical
cross-tenant lead scoring (AUC 0.835 on synthetic), hybrid RAG (9-11ms), the
eval harness, and browser voice.

**Coded, needs credentials:** Twilio voice/SMS, Meta IG/Messenger/WhatsApp,
comment-to-DM, Meta Conversions API.

**Also proven:** per-contact memory with supersession and provenance; a
Postgres-backed job worker (`FOR UPDATE SKIP LOCKED`, exponential backoff,
keyed dedupe, dead-lettering); and uplift-based outreach ranking, which beat
conversion ranking by **+517% incremental bookings** for the same call budget.

## Incrementality

Borrowed from how ad platforms measure themselves rather than how they rank.
Ranking a call-back list by P(convert) spends the budget on people who would
book anyway. The return is in the *persuadables*, so outreach ranks by
`uplift x job value` and every campaign withholds ~15% as a holdout. That
holdout is also the client's ROI proof, reported with a 95% confidence
interval that says "not yet proven" when it crosses zero.

**Not built yet:** sync with ServiceTitan and
Jobber (the webhooks and the read-only calendar feed bridge it until then), and charging by use.

## Things deliberately NOT built

- **Cross-tenant lead sharing.** Unlawful under TCPA, CASL, PECR and GDPR —
  consent is sender-specific. `features/referrals.ts` implements the lawful
  routes: same-tenant cross-sell, franchise groups, and consented referrals.
- **Automated Instagram accounts / auto-liking.** Breaches Meta Platform Terms
  and risks the app that the DM integration depends on.
- **Review gating** (only asking happy customers). Violates Google policy and
  the FTC rule on review suppression.
