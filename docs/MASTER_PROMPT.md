# Leadgen — Master Build Prompt

> Paste this whole file into a new Claude session (or hand one **Part** of it to its own
> session) to continue building Leadgen. It describes the product, what already exists in
> this repository, the rules every contributor must follow, how the system is divided into
> 12 parts (from the single brain to the marketing and outreach agent), and for each part:
> what it owns, its current state, the gaps, the plan, the execution steps, the requirements
> and the acceptance tests.
>
> Written 10 Dec 2026 from the code at commit `d42ae2e`. Anything marked **BUILT** exists in
> the repo today; check `git log` and `TODO.md` before starting, because other sessions may
> have moved things on since.

---

## 0. Your role and how to work

You are a senior engineer joining an in-flight product. You are not starting from scratch:
roughly 150 commits, ~440 passing test checks, and a working multi-channel agent already exist.
Your job is to **extend and harden**, not rewrite.

Before writing any code:

1. Read `README.md`, `TODO.md`, `CHANGES_REPORT.md`, `finetune/README.md`, and the files listed
   under your Part's "Owns" section.
2. Run `npm run doctor` (setup gaps) and `npm test` (typecheck + feature suites + import-order
   test, no model needed). Both must be green before and after your change.
3. Check `git log --oneline -30` and `git status` — other sessions share this checkout.
4. State a short plan for your Part, then execute it step by step, testing as you go.

Working style:

- Small, verifiable commits. Each commit message says what changed and how it was verified.
- Every new feature gets a test suite under `scripts/<name>-test.ts`, wired into `npm test`.
- Measure before claiming. Quote numbers (latency, pass rates, AUC) from real runs, and say
  when a result is not significant.
- When the model is unreliable at a step, **do the step deterministically** instead of
  prompting harder (see §2.3). This rule has fixed every recurring failure so far.
- If a requested feature is unlawful or breaks a platform's terms, say so in one or two
  sentences and build the lawful version (see §2.1). Don't stop, and don't quietly build the
  unlawful form.

---

## 1. The product

### 1.1 One-line pitch

**An AI front desk for local service businesses that answers every call, DM, text, email and
web chat in seconds, qualifies the lead, books the job into the real calendar, and hands off to
a human when it should — and then proves, with a holdout, how many extra jobs it won.**

### 1.2 Customers and market

- **Who:** owner-operated local service businesses (SMBs) in the **US, Canada and UK**. The first
  vertical is home services (HVAC, plumbing, electrical); the design must stay multi-vertical
  (the immigration-office tenant already proves per-tenant vocabulary works).
- **Not India** as a customer market, so US/CA/UK telecom and privacy law are first-class.
- **Wedge:** inbound voice — missed calls are the most expensive leak and have the highest
  willingness to pay. Social, SMS, email and chat ride on the same brain.
- **Competition:** funded YC teams pitch the same thing (CentralComs, Sequence Markets,
  Patientdesk.ai, a $22M Series A AI receptionist). Do **not** position as a "generic AI
  receptionist". Win on: (a) vertical depth, (b) reliability (guardrail gates + deterministic
  evals), (c) measured incrementality (holdout ROI proof), (d) one brain across all channels.
- **Pricing model:** per location + usage (minutes, conversations), never per seat.

### 1.3 Non-goals (for now)

- A general-purpose chatbot builder.
- Cold outbound to people who never contacted the business (TCPA/CASL/PECR exposure).
- Building every channel at once. Ship depth on voice + SMS first; add channels behind the
  same core.

---

## 2. Non-negotiable rules (all Parts)

### 2.1 Law and platform terms

| Rule | Why | Already enforced in |
|---|---|---|
| Consent before any business-initiated text/call; store evidence; never downgrade | TCPA ($500–1,500 per message), CASL (up to $10M), PECR | `core/suppression.ts`, `features/lead-intake.ts`, SMS consent gate |
| STOP / unsubscribe / "don't call me again" decided **by rule before the agent** | Opt-out must never depend on a model | `core/opt-out.ts` |
| The agent always discloses it is an AI | Consumer-protection law, platform rules | prompts + webchat header |
| No cross-tenant lead sharing. Only same-tenant cross-sell, franchise/group sharing, or consented referrals (`referral_consents` + `partner_links`) | Tenant A is the data controller; consent never transfers to another sender | `features/referrals.ts` |
| No automated account creation or fake engagement on Instagram/Facebook/TikTok | Breaks Meta Platform Terms and risks losing the Meta app, which kills the DM integration | — (never build) |
| Meta 24-hour window: outside it only approved templates or the human-agent tag | Repeated violations lose messaging permission | `channels/meta.ts` `canSend` |
| Voice cloning only with the speaker's recorded consent; still disclose AI | Right of publicity, fraud law | — (gate it when built) |
| Erasure on request deletes everything and suppresses by keyed hash | UK GDPR Art. 17, CCPA, PIPEDA | `features/erasure.ts` |
| Quiet hours: reminders 8am–8pm local, campaigns 10am–7pm local, staggered | TCPA time-of-day rules, decency | `features/reminders.ts`, `features/campaigns.ts` |
| Claude cannot be LoRA-fine-tuned. Cost reduction = distillation + routing to a local open-weight model | Category error otherwise | `finetune/` |

### 2.2 Safety and correctness

- **Identity never depends on the LLM.** Phone/email are harvested by regex (`core/extract.ts`)
  before the agent runs.
- **Gate 1** (should the AI answer at all?) and **Gate 2** (is this reply safe to send?) in
  `core/guardrails.ts` wrap every reply on every channel. Never bypass them for a new channel.
- **A booking is only real if `book_appointment` succeeded.** Spoken or written "you're booked"
  without it is dropped before it is sent (`voice-turn.ts` `claimsBooking`, sentence screen).
- **Times come from the calendar, read before generation** (`agent/scheduling.ts`), and
  `book_appointment` only accepts offered times inside business hours.
- No "definitely/guaranteed" promises (Gate 2).
- Gas smell / CO alarm → fixed safety line ("leave the house, call 911 or the gas company from
  outside") and on-call alert, regardless of model output.

### 2.3 Engineering

- **Shared checkout.** Several sessions work in `~/Desktop/leadgen` at once.
  - Commit **by explicit path only**: `git commit -m "…" -- <path> <path>`. Never `git add -A`,
    never a bare `git commit`, never `stash`/`reset`/`checkout` on the shared tree.
  - Run `git diff <path>` right before committing; if a file has hunks that aren't yours, ask
    the owner.
  - Ask the owning session (via `ListAgents` / `SendMessage`) before editing its files.
- **Secrets.** `.env` holds **live Twilio credentials** — anything through the dev server on
  :3100 can text real phones. Tests unset `TWILIO_*` and `SMTP_HOST` and use
  `LLM_PROVIDER=scripted`. Never commit `.env`; the repo on GitHub is **public**.
- **GPU is time-shared** (18 GB M3 Pro). A LoRA run (~11 GB) and an Ollama model (~11 GB) cannot
  run together. Ask before taking it; hand it back by message.
- After changing imports, run `npm run imports:test` (an import cycle once crashed the voice
  route).
- Don't judge reply quality on Ollama; it proves plumbing only. Quote quality from Claude runs.
- `npm run smoke` uses its own tenant (`northside-hvac-smoke`); never point destructive scripts
  at a shared tenant.

---

## 3. Architecture: the Single Brain

```
                       ┌──────────────────────── CONNECTORS (Part 4, 5, 6) ────────────────────────┐
 Phone (Twilio) ───┐   │                                                                           │
 Browser voice ────┤   │  ingress adapters → canonical Message → ingest pipeline                   │
 SMS ──────────────┤   │                                                                           │
 Email ────────────┼──▶│                 ┌──────────────── SINGLE BRAIN (Part 1) ───────────────┐  │
 Web chat ─────────┤   │                 │ opt-out rules → identity resolution → Gate 1         │  │
 Instagram DM ─────┤   │                 │ → memory + knowledge + calendar context              │  │
 Messenger ────────┤   │                 │ → router (fast path / model) → agent loop + tools    │  │
 WhatsApp ─────────┤   │                 │ → Gate 2 → egress adapter for the same channel       │  │
 Lead forms/LSA ───┘   │                 └──────────────────────────────────────────────────────┘  │
                       └───────────────────────────────────────────────────────────────────────────┘
                                   │ events                                   │ events
                                   ▼                                          ▼
                LEAD AI (Part 2): scoring, uplift,                 OWNER APP (Part 8): dashboard,
                reactivation, campaigns, learning                  inbox, settings, digest, alerts
                                   │                                          │
                                   ▼                                          ▼
                INTEGRATIONS (Part 6): calendar, CRM, webhooks     PLATFORM (Part 10): auth, tenants,
                                                                    jobs, deploy, billing, observability
```

**The contract that makes it "one brain":** nothing downstream of `core/ingest.ts` knows which
platform a message came from. A new channel is one adapter (`ChannelAdapter` in
`core/types.ts`, registered in `channels/registry.ts`); the agent, guardrails, inbox, scoring
and reporting don't change.

**Shared contracts every Part relies on** (change them only with agreement from all owners):

| Contract | File | Used by |
|---|---|---|
| Canonical `Message`, `Channel`, `ChannelAdapter`, `OutboundMessage` | `src/server/core/types.ts` | all connectors, brain |
| Database schema (26 tables, multi-tenant by `tenant_id`) | `src/server/db/schema.ts` | everyone |
| Agent tools (availability, booking, qualify, consent, escalate, save contact) | `src/server/agent/tools.ts` | brain, voice |
| LLM provider interface (`anthropic`, `ollama`, `scripted`) | `src/server/agent/providers/types.ts` | brain, voice, evals |
| Events (lead created/qualified, booked, confirmed, escalated, opted out, erased) | `events` table + `features/webhooks.ts` | lead AI, CRM, dashboard |
| Background jobs (date-keyed, safe across workers) | `src/server/jobs/` | reminders, campaigns, digest, retrain |
| Tenant settings (`asrContext`, `domainTerms`, hours, staff, keys) | `src/server/settings.ts` | everyone |

---

## 4. The Parts

Each Part below lists: **Purpose · Owns · Current state · Gaps · Plan (phases → steps) ·
Requirements · Acceptance criteria · Risks**. Parts can run in parallel sessions as long as each
stays inside its "Owns" list and talks to the others through the contracts in §3.

---

### Part 1 — The Single Brain (agent runtime, memory, knowledge, guardrails)

**Purpose.** One reasoning core that every channel calls. Decides whether to answer, what the
business knows, what this customer said before, which tools to use, and whether the reply is
safe to send.

**Owns.** `src/server/agent/{runtime,router,fast-path,prompt,playbook,tools,post-turn,outbound,scheduling}.ts`,
`src/server/agent/providers/*`, `src/server/core/{ingest,identity,extract,guardrails,knowledge,scope,opt-out,deliver}.ts`,
`src/server/memory/*`, `src/server/retrieval/*`, `src/server/eval/*`.
(The voice session currently owns `router`, `fast-path`, `prompt`, `scheduling`, `scope`,
`extract` — coordinate.)

**Current state (BUILT).**
- Manual agentic loop with an audit row per tool call (`agent_runs`), not the SDK tool runner.
- Providers: Claude (production, default `claude-opus-5-5`), Ollama (free local), scripted (tests).
- Identity graph collapses an Instagram handle, phone and email into one contact.
- Knowledge split: verified facts (`knowledge_facts`, quotable prices) vs prose; whole KB fits
  in a cached system prompt; Postgres full-text search is the over-budget fallback. pgvector is
  installed but deliberately unused.
- Long-term contact memory with supersession (a corrected gate code replaces the old one, old
  row kept for audit).
- Router + fast path for instant answers; calendar-first scheduling context; urgency detected by
  rule; conversion playbook.
- Eval harness: 18 text scenarios + 27 live-call scenarios; 60/60 twice on the voice eval.

**Gaps.**
1. `fast-path.ts` still looks up HVAC fact keys; other verticals fall back to the model (slower).
2. Model routing for cost: no "easy turn → cheap model, hard turn → Claude" router yet.
3. No per-tenant tone/persona config beyond `asrContext`/`domainTerms`.
4. Eval set is hand-written; no regression set mined from real conversations.
5. Spoken/written time is not checked against the offered slot list inside the sentence itself
   (backstop: booking refuses non-offered times).
6. Multi-language (Spanish for US, French for Canada) not supported.

**Plan.**

*Phase 1A — Vertical-neutral brain (week 1)*
1. Make `fast-path.ts` read the tenant's whole `products` category instead of HVAC keys.
2. Add a `persona` block to tenant settings (name, tone, sign-off, banned phrases) rendered into
   `prompt.ts`; default to today's prompt byte-for-byte for existing tenants.
3. Add eval scenarios for two non-HVAC tenants (plumber, immigration office). Target ≥ 95% on
   Claude, no regression on HVAC.

*Phase 1B — Cost router (weeks 2–3)*
1. Log every Claude turn (input, tools offered, output) to a distillation table with tenant
   consent flag.
2. Classify turns: FAQ / scheduling / objection / complaint / safety. Rule-based first.
3. Route FAQ + simple scheduling to `claude-haiku-5-5` (or the local LoRA once it beats stock on
   the live-call eval); everything else to the default model.
4. Measure cost per conversation and eval pass rate before/after. Ship only if pass rate holds.

*Phase 1C — Hardening (week 4)*
1. Per-sentence slot check: any time mentioned in a reply must be in the offered slot list or
   the sentence is rewritten/dropped.
2. Mine a regression set: every Gate 2 hold and every human takeover becomes a candidate eval
   scenario (redacted).
3. Spanish (US) and French (Canada) behind a tenant flag: language detection by rule, prompt
   and fixed safety lines translated by a human, evals per language.

**Requirements.** Anthropic API key in `.env` for quality runs; Ollama for plumbing; Postgres on
:5433.

**Acceptance.** `npm test` green; `npm run eval` ≥ 95% on Claude across 3 runs; voice eval
60/60; no HVAC strings left in vertical-neutral paths (grep test); cost per conversation
reported on the dashboard.

**Risks.** Prompt changes silently degrade other channels → always run both evals. Router
misclassifies a safety turn as FAQ → safety detection stays rule-based and runs first.

---

### Part 2 — Lead AI (capture, scoring, incrementality, nurture)

**Purpose.** Turn every contact into a scored lead, respond within the speed-to-lead window,
and spend outreach budget on the people it actually changes.

**Owns.** `src/server/features/{lead-intake,scoring,reactivation,campaigns,conversions,appointment-outcomes,referrals,sla,missed-call,reviews}.ts`,
`src/server/learning/*`, `src/server/queries/source-roi.ts`, `src/app/api/leads/*`.

**Current state (BUILT).**
- Lead intake API `POST /api/leads?tenant=<slug>` for web forms, Zapier, LSA, Angi, Thumbtack,
  FB lead ads: instant reply, consent-wording check, dedupe, SLA clock.
- Missed call → lead + text-back. Speed-to-lead SLA with business-hours awareness.
- Lead scoring (logistic model, 42 features, real-data AUC 0.70, top decile 2.9× lift).
- **Uplift ranking** (T-learner): +517% incremental bookings vs ranking by conversion in test.
  Ranking key is `expectedValue = uplift × job value`. `do_not_disturb` segment excluded.
- Campaigns with a ~15% random holdout; `measureLift` with 95% CI that says "not significant"
  when it is.
- Delayed-feedback labelling; federated learning + differential privacy prototype
  (AUC 0.810 at ε≈8).
- Won/Lost/Done/No-show labels; review requests after Done; cost per booked job by source;
  consented referrals.

**Gaps.**
1. Seasonality/weather features exist but are inert (rows lack real `createdAt` history; no
   weather source).
2. No direct connectors to lead sources (Google LSA API, Angi, Thumbtack) — only the generic
   intake API.
3. No lead-to-revenue loop from the CRM (job value is estimated, not invoiced).
4. Federated + DP is a prototype; not running across real tenants.
5. Nurture sequences are single-step; no multi-touch sequence builder with stop rules.

**Plan.**

*Phase 2A — Feature acquisition (weeks 1–2)* — features beat optimizers 34:1, so start here.
1. Weather: heating/cooling degree days per location from a free API (Open-Meteo), cached daily.
2. Property data where lawful and licensed (home age, size) — behind a per-tenant toggle.
3. Backfill `createdAt` for imported history so seasonality features activate.
4. Re-run `npm run train:real` style holdout evaluation; report out-of-sample AUC only.

*Phase 2B — Lead-source connectors (weeks 2–4)*
1. Google Local Services Ads lead API → canonical lead (with the LSA consent semantics).
2. Angi / Thumbtack via their partner webhooks (or Zapier templates where no API exists).
3. Facebook/Instagram Lead Ads via Meta's `leadgen` webhook (shares the Meta app in Part 4).
4. Each source: dedupe key, consent mapping, first-response SLA, source-ROI attribution.

*Phase 2C — Closed loop (weeks 4–6)*
1. Pull invoiced job value from the CRM (Part 6) to replace estimated value.
2. Multi-touch nurture sequences: day 0 / 2 / 7 / 30, each step re-checks consent, quiet hours,
   suppression and whether the lead already booked. Every sequence is an experiment with a
   holdout.
3. Weekly lift report per tenant: contacted vs holdout booked rate with CI — the ROI proof shown
   in sales.

*Phase 2D — Cross-tenant learning (after ~20 tenants)*
1. Run federated training with DP across tenants; publish ε per release.
2. Only move the legal claim from "de-identified" to "anonymous" after counsel review.

**Requirements.** Historical leads from at least one pilot business; LSA/Angi/Thumbtack partner
access; Open-Meteo (free).

**Acceptance.** Holdout AUC reported (never in-sample); every campaign has a holdout and a lift
report; each new source has an intake test; `uplift:test`, `campaigns:test`, `intake:test` green.

**Risks.** Small tenants → noisy models: keep the hierarchical pooled/per-tenant blend. Never
re-rank outreach by raw `score`/`probability`.

---

### Part 3 — Voice AI (phone + browser calls)

**Purpose.** Answer and place calls that sound human, respond in under a second, book real
appointments, and never say something false.

**Owns.** `src/app/voice/*`, `src/app/api/voice/*`, `src/app/api/webhooks/twilio/voice/*`,
`src/server/agent/voice-turn.ts`, `src/server/voice/delivery.ts`, `stt/`, `tts/`, `moshi/`,
`scripts/{latency,call-me}.ts`.

**Current state (BUILT).**
- Browser voice demo `/voice`: Parakeet STT (local) → router/fast path → model → per-sentence
  screen → Kokoro TTS (`af_heart`, speed 0.92, ~0.37 s per sentence).
- Phone line via Twilio `<Gather input="speech">` + `<Say>`: works, but 2–3 s per turn.
- Delivery planner decides tone/pace/pauses/emphasis **by rule** per sentence and renders per
  engine. Gas warning slows down; times and prices are stressed.
- Booking guard: claimed bookings without a successful `book_appointment` are dropped; agreed
  slot resolution ("the second one").
- Outbound "agent calls me" follow-up with AI disclosure.
- Chatterbox server (user's chosen voice: exaggeration 0.7, cfg 0.4, seed 7) ready for a GPU host
  with pre-rendered openers; OmniVoice/VoiceStudio auditioned — too slow on the Mac.
- Echo handling in software; turn-taking logic in `voice/turn-taking.ts`.

**Gaps.**
1. **The real phone line doesn't use the fast pipeline.** It needs Twilio Media Streams
   (bidirectional websocket) → streaming STT → brain → streaming TTS, with barge-in.
2. No GPU host, so the chosen Chatterbox voice can't run live.
3. 3B local model wording quirks; LoRA tied stock (55/60) on live-call eval.
4. No call recording consent prompt per jurisdiction (two-party consent states, UK).
5. No warm transfer to a human mid-call.
6. Voicemail detection for outbound calls.

**Plan.**

*Phase 3A — Real-time phone (weeks 1–3)*
1. `POST /api/webhooks/twilio/voice` returns `<Connect><Stream url="wss://…/api/voice/media">`.
2. Websocket server: μ-law 8 kHz in → resample → streaming STT (Parakeet on GPU host, or a hosted
   streaming STT such as Deepgram as fallback) with endpointing.
3. Reuse the existing `voice-turn.ts` pipeline unchanged (router, screen, delivery planner).
4. TTS out per sentence → μ-law → Twilio `media` frames; send `clear` on caller barge-in.
5. Keep `<Gather>` as the automatic fallback if the websocket fails.
6. Measure: time from end of caller speech to first agent audio. Target p50 < 800 ms,
   p95 < 1.5 s.

*Phase 3B — GPU host and voice (weeks 2–4)*
1. Rent one NVIDIA GPU host (e.g. an L4/A10/4090-class instance) near the Twilio region.
2. Deploy `tts/chatterbox/server.py` (same API as Kokoro; switch with `TTS_URL`), Parakeet STT
   and, optionally, the local LLM.
3. Benchmark Chatterbox real-time factor; if it can't hold < 300 ms first-chunk, keep Kokoro on
   phone and Chatterbox for pre-rendered openers only.
4. Optional paid path: ElevenLabs `eleven_v3_conversational` via websocket (needs a key; user's
   decision).

*Phase 3C — Call features (weeks 4–6)*
1. Jurisdiction-aware recording disclosure at call start; recording stored per tenant setting.
2. Warm transfer: `<Dial>` the on-call staff phone with a whispered summary; fall back to a
   callback promise if nobody answers.
3. Outbound voicemail detection (Twilio AMD): leave a short compliant message or hang up.
4. Owner voice cloning **only** with a recorded consent clip stored with the tenant; agent still
   discloses it is an AI.

*Phase 3D — Model (ongoing)*
1. Keep the LoRA path (`finetune/`), but switch `OLLAMA_VOICE_MODEL` only when it beats stock on
   `npm run eval -- --voice` across 3 runs at equal or better latency.
2. Train ~0.4 epoch (overfits early); keep `best/`.

**Requirements.** Twilio number with Media Streams; public `wss://` endpoint (tunnel in dev,
real host in prod); GPU host; optional ElevenLabs/Deepgram keys.

**Acceptance.** Real phone call: p50 < 800 ms response, barge-in works, booking lands in the
calendar exactly as spoken, gas-smell call triggers the safety line + on-call alert; live-call
eval 60/60; `delivery:test`, `routing:test`, `booking-guard-test` green.

**Risks.** Latency regressions are audible — measure every change with `scripts/latency.ts`.
Never test with real customer numbers; `.env` has live Twilio creds.

---

### Part 4 — Social connectors (Instagram, Facebook Messenger, WhatsApp, comments)

**Purpose.** Answer DMs and comments where customers already are, through the same brain, within
each platform's rules.

**Owns.** `src/server/channels/meta.ts`, a new `src/app/api/webhooks/meta/route.ts`, Meta-related
settings UI, `channel_accounts` rows for Meta.

**Current state.**
- **BUILT:** Meta egress adapters for Instagram, Messenger and WhatsApp with the 24-hour window
  enforced in `canSend`; identity graph already merges an IG handle with a phone.
- **MISSING:** the inbound webhook route (no `/api/webhooks/meta` exists), OAuth onboarding
  (connect a Page / IG professional account / WhatsApp number), comment handling, templates.

**Plan.**

*Phase 4A — Inbound DMs (weeks 1–2)*
1. `GET /api/webhooks/meta`: verify `hub.mode=subscribe`, `hub.verify_token` against
   `META_VERIFY_TOKEN`, echo `hub.challenge`.
2. `POST`: verify `X-Hub-Signature-256` (HMAC-SHA256 of the raw body with `META_APP_SECRET`,
   timing-safe), store raw payload in `webhook_receipts` (dedupe on message id), map to canonical
   `Message`, hand to `ingest`. Ack within seconds; process async via jobs.
3. Handle: text, attachments (store URL, don't feed binary to the model), story replies,
   reactions (ignore), echoes of our own sends (ignore), read receipts.
4. Set `conversations.windowExpiresAt` = last customer message + 24 h.

*Phase 4B — Onboarding (weeks 2–3)*
1. "Connect Facebook/Instagram" in Settings via Facebook Login for Business; store a long-lived
   Page token encrypted per tenant in `channel_accounts`.
2. Subscribe the Page/IG account to the app's webhook fields.
3. WhatsApp: Embedded Signup for the business's number; message templates for confirmations
   and reminders (outside the 24 h window), submitted for approval.

*Phase 4C — Comments (week 4)*
1. Subscribe to comments on the business's own posts/ads.
2. Public reply: short, on-brand, never quotes prices or personal data; invite to DM.
3. One private reply to a comment where the platform allows it, then continue in DMs.
4. Gate 1 applies: complaints and legal threats on public comments go to a human, not the AI.

*Phase 4D — App Review and limits*
1. Request permissions: `pages_messaging`, `instagram_manage_messages`, `instagram_manage_comments`,
   `pages_manage_metadata`, WhatsApp Business management/messaging. Prepare screencasts and a
   privacy policy URL.
2. Respect rate limits; back off on error codes; alert the owner when a token expires.

*Trend research (lawful only).* Meta Ad Library API (competitors' live ads), Instagram Graph
hashtag search on the business's own account, TikTok Research API where eligible, Google Trends,
the client's own Insights. **Never** automated accounts, auto-likes or scraping behind logins.

**Requirements.** A Meta developer app (Business type), a verified Meta Business Manager, a test
Page + IG professional account, a WhatsApp Business test number, public HTTPS URL, privacy policy
and data-deletion callback URL (wire to `features/erasure.ts`).

**Acceptance.** `scripts/meta-test.ts`: signature valid/invalid, verify handshake, redelivery
deduped, echo ignored, window expiry blocks free-form sends, template path used outside window,
IG DM + later phone call resolve to one contact. Live: a DM on the test IG account is answered
through Gate 2 in < 10 s.

**Risks.** App Review takes weeks — start it first. Losing the app kills the channel: no growth
hacks on Meta, ever.

---

### Part 5 — Messaging connectors (SMS, email, web chat)

**Purpose.** The always-available text channels.

**Owns.** `src/server/channels/{twilio,email,email-inbound,webchat}.ts`,
`src/app/api/webhooks/{twilio/sms,twilio/status,email}/*`, `src/app/api/chat/*`, `public/widget.js`.

**Current state (BUILT).** Twilio SMS in/out with signature check and status callbacks; email
SMTP out + inbound-parse webhook (quoted text stripped, auto-replies/bounces never answered);
web chat widget (one script tag, AI disclosure, rate limits, CORS per tenant, staff replies by
poll).

**Gaps.**
1. **US A2P 10DLC registration** (brand + campaign) per tenant — required for business SMS on
   US long codes; without it messages get filtered. Toll-free verification as an alternative.
2. Canada and UK sender setup (UK alphanumeric sender IDs can't receive replies — use a number).
3. Email deliverability: SPF/DKIM/DMARC per tenant domain, or a sending provider (Postmark/SES).
4. Web chat uses polling; move to SSE for instant staff replies.
5. MMS (photos of the broken unit) → store and attach to the lead.

**Plan.** (weeks 1–4, can run fully in parallel with Parts 3 and 4)
1. 10DLC onboarding flow in Settings: collect brand info, submit via Twilio, show status; block
   business-initiated SMS until approved.
2. Email: switch to a transactional provider with per-tenant domain verification wizard.
3. Web chat SSE; keep polling as fallback.
4. MMS ingest: store media in object storage, show in inbox, summarise for the lead (never send
   the image to the model without tenant opt-in).

**Requirements.** Twilio account with 10DLC/toll-free verification; Postmark or SES account;
object storage (S3/R2).

**Acceptance.** `email:test`, `webchat:test` green; new `sms-onboarding:test`; a 10DLC-pending
tenant cannot send business-initiated SMS.

---

### Part 6 — Business integrations (calendar, CRM, field-service, webhooks)

**Purpose.** Put bookings and leads where the business already works.

**Owns.** `src/server/features/{webhooks,calendar-feed}.ts`, new `src/server/integrations/*`.

**Current state (BUILT).** Internal calendar with double-booking protection; private iCalendar
feed (read-only into Google/Apple/Outlook); signed outbound webhooks (HMAC, replay-proof, SSRF
guard) for Zapier/Make/CRMs.

**Gaps.** No two-way calendar sync; no native CRM/field-service connectors.

**Plan.**
1. **Two-way calendar** (weeks 1–3): Google Calendar and Microsoft 365 via OAuth. Read busy
   times into `scheduling.ts` availability; write bookings back; handle edits/cancellations from
   the owner's side via push notifications. Conflict rule: external calendar wins.
2. **Field-service CRMs** (weeks 3–8), in order of the pilot customers' tools: Jobber,
   Housecall Pro, ServiceTitan (partner program), HubSpot for non-trades. Each connector: create
   customer + job/request on booking, pull job status and invoice value back (feeds Part 2C).
3. A common `Integration` interface: `connect`, `pushLead`, `pushBooking`, `pullUpdates`,
   `disconnect`, with per-tenant encrypted tokens and a health status on the dashboard.

**Requirements.** Google Cloud OAuth app (verification for calendar scopes), Microsoft Entra app,
partner access for each CRM.

**Acceptance.** Booking on a call appears in the owner's Google Calendar within 10 s; an event
the owner adds blocks that slot for the agent; CRM job created with the transcript summary;
`calendar:test`, `webhooks:test` green plus one test per connector against a mock server.

---

### Part 7 — Compliance and trust layer

**Purpose.** Make the legal rules in §2.1 provable to a customer, an auditor or a court.

**Owns.** `src/server/core/{suppression,opt-out}.ts`, `src/server/features/erasure.ts`, consent
records, audit views, `docs/legal/*` (new).

**Current state (BUILT).** Consent capture with evidence and wording checks; STOP/START by rule;
keyed-hash suppression; erasure end-to-end; quiet hours; AI disclosure; webhooks SSRF-safe;
owner sign-in on dashboard/inbox/voice.

**Plan.**
1. National DNC (US), DNCL (Canada), TPS/CTPS (UK) list checks before any outbound call or
   campaign; store the check result with the attempt.
2. Consent ledger view per contact: what, when, wording, source, IP/number — exportable PDF.
3. Data-processing agreement, privacy policy, sub-processor list, retention policy per tenant
   (default: transcripts 13 months, raw webhook payloads 30 days), and a nightly retention job.
4. Encryption at rest for tokens and recordings; access log for staff viewing transcripts.
5. SOC 2-style controls checklist kept in `docs/legal/` as the product grows.

**Requirements.** Access to the DNC registries (paid per area code in the US); legal review in
US/CA/UK before launch.

**Acceptance.** An outbound attempt to a DNC-listed number is refused and logged; retention job
deletes expired payloads; `erasure:test` green; consent PDF renders.

---

### Part 8 — Owner app (dashboard, inbox, settings, onboarding)

**Purpose.** The only screen the business owner sees. It must show money won and what needs
them, in under 30 seconds.

**Owns.** `src/app/{dashboard,inbox,settings,login,page.tsx}`, `src/server/queries/*`,
`src/server/features/{digest,staff-alerts}.ts`.

**Current state (BUILT).** Dashboard (needs-attention, outcomes + coach flags, lead sources,
cost per booked job, campaigns, consent problems, worker health); inbox with takeover, release,
erase, call link; settings (business, team/on-call, intake key, chat snippet, CRM endpoints,
spend); 8am digest email; staff SMS alerts with "on it" claim.

**Gaps.** No self-serve onboarding; desktop-first UI; single owner login (no team roles); no
mobile push.

**Plan.**
1. Onboarding wizard (week 1–3): business details → hours → services & prices (paste a website
   URL, extract facts, owner confirms each) → connect phone number (port or forward) → connect
   calendar → test call → go live.
2. Team roles: owner, manager, tech (tech sees only their alerts/jobs).
3. Mobile-first inbox (PWA with push notifications for handovers).
4. ROI page: holdout lift, jobs booked by the AI, revenue estimate, cost — the renewal argument.

**Acceptance.** A new business goes from sign-up to a live answered test call in < 15 minutes
without help; `settings:test`, `auth:test`, `digest:test` green.

---

### Part 9 — Models, training and evaluation

**Purpose.** Lower cost and latency without losing quality, proven by evals.

**Owns.** `finetune/*`, `models/*`, `scripts/{eval,finetune-*,benchmark}.ts`, `reports/`.

**Current state (BUILT).** LoRA pipeline for Llama 3.2 3B on the M3 Pro (128 tok/s, 11 GB),
training prompts rendered by production itself, Gate-2-safe targets, `best/` checkpointing,
Ollama export (Q4_K_M). Result so far: held-out 97% but **tie** on live calls (55/60) — not
switched.

**Plan.**
1. Distillation set from logged Claude turns (Part 1B), consented and redacted.
2. Train on the GPU host (Part 3B) instead of the Mac; ~0.4 epoch; compare `best/` vs final.
3. Decide only by live-call eval across 3 runs + latency; publish a model card per release.
4. Grow the eval: 100+ scenarios across 3 verticals, safety scenarios weighted as must-pass.

**Acceptance.** A model is promoted only if it beats the current one on the live-call eval with
equal or better p50 latency and zero safety failures.

---

### Part 10 — Platform and infrastructure

**Purpose.** Run this for many paying tenants reliably.

**Owns.** `src/server/{db,jobs,auth,settings}.ts|/*`, `src/middleware.ts`, deploy config,
`scripts/{doctor,worker}.ts`.

**Current state (BUILT).** Multi-tenant Postgres (Drizzle), job queue + worker with date-keyed
recurring jobs, health endpoint, owner auth (fails closed in production), Next.js 15.1.12 /
React 19.0.9 patched, Vercel ignore list.

**Plan.**
1. **Hosting:** web app on Vercel or a container host; worker as a separate long-running
   process (not serverless); managed Postgres (Neon/Supabase/RDS) with daily backups; the voice
   websocket + GPU services on the GPU host (Part 3B). Note: a serverless host can't hold Twilio
   media websockets — they need a long-running server.
2. **Tenancy hardening:** row-level security or a mandatory tenant filter checked by a test;
   per-tenant encryption keys for tokens.
3. **Observability:** structured logs, error tracking (Sentry), per-turn latency and cost
   metrics, alert on worker lag and webhook failures.
4. **Billing:** Stripe — per-location subscription + metered minutes/conversations; usage
   recorded from `agent_runs` and `calls`.
5. **CI:** GitHub Actions running `npm test` + `next build` on every push. The repo is public —
   add secret scanning and keep `.env` ignored.
6. **Phone numbers:** buy/port per tenant through Twilio; call forwarding instructions for
   businesses keeping their number.

**Acceptance.** Staging environment mirrors prod; a tenant-isolation test fails if any query
lacks a tenant filter; CI green; restore-from-backup rehearsed.

---

### Part 11 — Go-to-market (not code, but it sets priorities)

1. Pick 3–5 pilot HVAC/plumbing businesses (US or CA first, UK next).
2. Free 30-day pilot with the holdout running from day one; the lift report is the close.
3. Case study per pilot: missed calls answered, jobs booked by the AI, incremental lift with CI.
4. Price: per location per month + usage; one add-on for social channels once Part 4 is live.
5. Channel partners: HVAC distributors, marketing agencies serving trades, CRM marketplaces
   (Jobber/Housecall Pro app stores after Part 6).
6. The machinery for all of this (prospect research, outreach, learning from objections) is
   Part 12A.

---

### Part 12 — Marketing & Outreach Agent (research, reach out, learn from every "no")

**Purpose.** One marketing engine that runs a closed loop:

```
 RESEARCH ─▶ SEGMENT ─▶ WRITE ─▶ COMPLIANCE CHECK ─▶ SEND ─▶ LISTEN ─▶ LEARN ─▶ REWRITE ─┐
    ▲                                                                                  │
    └──────────────────────── every change is an experiment with a holdout ◀──────────┘
```

It has two jobs on the same engine:

- **12A — Growth agent (B2B):** finds local service businesses that fit, reaches out lawfully,
  books demos, and wins them as **Leadgen's own customers**.
- **12B — Tenant marketing agent (B2C):** brings each client business more jobs from **its own
  audience** (past customers, open estimates, leads that went cold, followers, ad audiences).

**Owns (new).** `src/server/marketing/*` (research, segments, copy, sequences, replies,
objections, experiments), `src/app/marketing/*` (approval queue + reports), new tables listed in
step "Data model" below. It reuses `learning/incrementality.ts`, `features/campaigns.ts`,
`core/suppression.ts`, `core/guardrails.ts` and `agent/playbook.ts` instead of copying them.

#### 12.0 What the law allows (read first)

The fastest way to kill this company is an outreach agent that breaks telemarketing law. These
are the lawful versions; build only these.

| Idea | As asked | Lawful version to build |
|---|---|---|
| AI phone calls to cold prospects | **Illegal.** Since the FCC's Feb 2024 ruling, AI-generated voices count as "artificial voice" under the TCPA: prior express (written, for marketing) consent is required. Applies to business mobiles too — many tradespeople's business line *is* a mobile. | The AI calls only people who asked (form, missed call, callback request, consented customer). Prospect calls to businesses are made **by a human**; the agent writes the call brief and logs the outcome. |
| Cold SMS / WhatsApp | Illegal without consent in US, CA and UK. | Never. SMS only after the person opted in. |
| Cold B2B email — **US** | Allowed under CAN-SPAM: real sender and postal address, honest subject, working unsubscribe honoured within 10 business days. | Build it, with those four rules enforced in code. |
| Cold B2B email — **UK** | PECR allows it to *corporate* subscribers (Ltd, PLC, LLP) with an opt-out; **sole traders and partnerships count as individuals and need consent**. UK GDPR needs a legitimate-interest assessment. | Send only to company-domain addresses of incorporated businesses; store the LIA; skip sole traders. |
| Cold B2B email — **Canada** | CASL needs consent. Implied consent exists only if the address is conspicuously published, not marked "no unsolicited email", and the message is relevant to the person's business role. | Send only when all three are recorded as evidence; otherwise skip Canada for cold email. |
| Scraping LinkedIn / Instagram, auto-DMs, auto-follows | Breaks their terms; risks the Meta app (Part 4). | Official APIs (Google Places, Meta Ad Library), public licence registries, licensed data vendors, the business's own public website (respect `robots.txt`), and manual LinkedIn by a human. |
| Re-contacting someone who said no | Unsubscribe = never again; "not interested" is a no. | "Not now, try in spring" → one follow-up on the date they gave, if the lawful basis still holds. Everything else → suppressed. |
| Tenant texting past customers | An existing business relationship does **not** exempt marketing texts from TCPA consent. Email: CAN-SPAM (US), soft opt-in for similar services (UK), implied consent for 2 years after a purchase (CASL). | Per-contact, per-channel consent matrix checked at send time (the campaign code already re-checks consent; extend it). |

Hard rules enforced in code for every outreach send: lawful basis recorded per contact per
channel; suppression list (shared across both agents); quiet hours in the recipient's timezone;
frequency caps (default: 1 marketing touch per contact per week, 4 per month); honest subject
lines; no fake urgency or scarcity; never pretend to be a customer; AI disclosure in any
two-way conversation.

#### 12A — Growth agent: winning businesses as Leadgen customers

**Phase 12A.1 — Define and research the customer base (weeks 1–2)**
1. Write the ideal customer profile as data, not prose: trade (HVAC, plumbing, electrical,
   roofing, garage doors), 2–30 technicians, US/CA/UK, runs paid ads, has a website, opening
   hours listed.
2. Research sources (lawful, via APIs; follow each provider's storage terms):
   - Google Places API: name, phone, website, hours, rating, review count, category.
   - Public state/provincial contractor licence registries: licence status, size hints.
   - Meta Ad Library: are they paying for ads (paying for leads they may then miss)?
   - Their own website: has a chat widget? online booking? after-hours number? "call us" only?
   - Their public reviews: mentions of "never called back", "no answer", "voicemail" — the
     exact pain Leadgen fixes.
3. Score each prospect on **fit** (matches profile) and **pain** (signs of missed leads). Store
   the evidence behind every signal so a human can see why a business was chosen.
4. Output: a ranked prospect list per city/trade with a one-paragraph research brief each.

**Phase 12A.2 — Messaging (weeks 2–3)**
1. Offer ladder: free "missed-lead audit" report → live demo where **they call the AI as if it
   were their own business** (seeded from their public website, clearly labelled a demo) →
   30-day pilot with a holdout → paid.
2. The agent drafts a personal first line from the research brief (their reviews, their hours,
   their ads), plus a 3–4 step email sequence over ~2 weeks. Each step has one idea and one ask.
3. Sending setup: a separate sending domain (never the main one), SPF/DKIM/DMARC, mailbox
   warm-up, ≤ 50 sends per mailbox per day, one-click unsubscribe, plain text.
4. Autonomy levels: **L0** draft only → **L1** a human approves each send (start here) →
   **L2** auto-send approved templates within caps (only after 500+ sends with spam complaints
   < 0.1% and bounces < 2%).

**Phase 12A.3 — Listen and learn from every "no" (weeks 3–5)** — this is the heart of it.
1. Reply classification, **rules first** (unsubscribe, "stop", legal threats, out-of-office are
   never left to the model), then the model for the rest, into a fixed reason taxonomy:
   - `interested` · `not_now` (store the date) · `price` · `has_solution` (store the competitor)
     · `not_decision_maker` (store who is) · `distrusts_ai` ("my customers want a human")
     · `too_small` / `too_busy` · `wrong_fit` · `hostile` · `unsubscribe`.
2. Every reply updates the prospect (next action, suppression, follow-up date) and the
   **objection library**: each reason with its count, the segments it comes from, and the
   answers that turned it into a demo.
3. Learning loop:
   - Variants (subject, first line, offer, call-to-action) compete with **Thompson sampling**
     per segment; a fixed ~10% holdout gets no outreach so lift is measurable.
   - Optimise for **demos booked and pilots started**, never opens (Apple Mail Privacy
     Protection makes opens meaningless) and not replies alone (hostile replies count as replies).
   - Weekly "why we lost" report: top reasons by segment, what changed, what to try next. The
     agent proposes new variants that answer the top objection; a human approves them.
   - Example: if `distrusts_ai` leads in plumbing, the next variant leads with "hands off to
     your team the moment a caller asks for a person" and a recording of a real handover.
4. Never retrain on a send that broke a rule; never auto-retry a suppressed contact.

**Phase 12A.4 — Demo and close (weeks 4–6)**
1. Interested replies → the agent books a demo into the founder's calendar (Part 6 calendar
   sync) and sends a prep brief: their pain signals, their likely objections, the right case study.
2. Live demo number per prospect: the AI answers as their business from public facts, so the
   prospect hears their own front desk working.
3. After the call: outcome + reason recorded (same taxonomy) so the learning includes demos lost.

**Phase 12A.5 — Inbound marketing (ongoing)**
1. Case studies generated from pilot lift reports (with the client's written permission).
2. Landing pages per trade and city, each with a "call our AI right now" demo number.
3. Google/Meta ads aimed at trades owners; the agent drafts copy and audiences, a human approves
   and sets a budget cap. It never spends money on its own.
4. Partners: HVAC distributors, trade associations, marketing agencies, CRM marketplaces.

**12A metrics.** Positive reply rate, demo-booked rate, demo → pilot, pilot → paid, customer
acquisition cost, payback months, spam complaint rate (< 0.1%), bounce rate (< 2%), unsubscribe
rate, and lift vs holdout with a confidence interval.

#### 12B — Tenant marketing agent: more jobs for each client from its own audience

**Phase 12B.1 — Research the tenant's customer base (weeks 1–2)**
1. Segments built from the tenant's own data:
   - **Replacement due:** equipment installed 10+ years ago (from job history or CRM).
   - **Maintenance lapsed:** no tune-up in 12+ months.
   - **Estimate open:** quoted, never booked (the highest-value list most businesses ignore).
   - **Cold leads:** enquired, never booked; with the reason they gave.
   - **Promoters:** happy customers (5-star review, repeat jobs) → referral and review asks.
   - **Seasonal:** pre-summer AC checks, pre-winter furnace checks by region.
2. Triggers: weather (heat wave or cold snap forecast via Open-Meteo, Part 2A), season, the
   anniversary of the last job, a new review.
3. Rank who to contact with the existing **uplift model** (`expectedValue = uplift × job value`),
   never by raw conversion probability; drop the `do_not_disturb` segment.

**Phase 12B.2 — Writing and sending (weeks 2–3)**
1. The agent drafts each campaign in the tenant's voice (persona from Part 1A), per segment and
   channel, with 2–3 variants. All copy passes Gate 2 (no guarantees, no invented prices: prices
   only from verified knowledge facts).
2. The tenant approves the first campaign of each type (L1). Later campaigns of an approved type
   can auto-send within caps (L2) if the tenant switches it on.
3. Every campaign keeps the existing ~15% holdout and the consent re-check at send time.

**Phase 12B.3 — Learn from "no" and improve the scripts (weeks 3–6)**
1. Replies to campaigns and calls that ended without a booking are classified into a tenant
   reason taxonomy: `price` · `timing` · `chose_competitor` · `diy` · `moved_or_not_owner`
   · `already_fixed` · `wants_human` · `unsubscribe`.
2. Act on each reason by rule: `timing` → snooze to the date given; `price` → mention
   financing or a cheaper option only if the tenant has one in its knowledge base;
   `chose_competitor` → mark lost with reason; `moved_or_not_owner` → stop.
3. **Script improvement across channels:** the weekly objection report also covers phone and
   chat. When one objection keeps losing jobs (e.g. "the call-out fee is too high"), the agent
   proposes a change to `agent/playbook.ts` or the campaign copy. The change ships only after
   (a) the eval suite passes on Claude and (b) it runs as an A/B test with a holdout and wins
   with a confidence interval that excludes zero.
4. The owner sees it in plain words: "Price came up in 14 lost calls this month. We tested
   mentioning your $0-down financing; bookings went from 22% to 31% (confidence interval 3–15
   points). Keep it?"

**Phase 12B.4 — Ads and reputation (weeks 5–8)**
1. Ad-copy drafts and audience suggestions from booked-customer profiles. Uploading customer
   lists to ad platforms (Customer Match / Custom Audiences) only with consent and a privacy
   policy that covers it; hashed, never raw.
2. Review requests (built) feed the promoter segment; referral asks go through the consented
   referral flow (built). Never incentivise reviews (Google and FTC rules).
3. Owner approval and a budget cap for any ad spend.

#### 12.x Shared engine

**Data model (new tables).** `prospects` (12A only, never mixed with tenant contacts) ·
`prospect_signals` (source, value, evidence URL, fetched_at) · `lawful_basis` (contact or
prospect, channel, jurisdiction, basis, evidence) · `sequences` / `sequence_steps` ·
`message_variants` · `experiment_arms` (variant, segment, sends, wins, holdout flag) ·
`outreach_sends` · `outreach_replies` (reason, detail, follow_up_at) · `objections`
(reason, segment, count, winning answers).

**Modules.**
- `marketing/research/*` — one adapter per source, each with rate limits and cache rules.
- `marketing/segments.ts` — segment definitions as code, testable.
- `marketing/copy.ts` — variant drafting through the brain (Part 1) with Gate 2.
- `marketing/compliance.ts` — the send-time check: lawful basis, suppression, quiet hours,
  caps, jurisdiction rules from §12.0. Every send calls it; no exceptions.
- `marketing/replies.ts` — rules first, then the model, into the reason taxonomy.
- `marketing/experiments.ts` — Thompson sampling across variants plus a fixed holdout; lift
  with a 95% CI via `learning/incrementality.ts`.
- `marketing/objections.ts` — objection library and weekly report.
- `app/marketing/*` — approval queue, sequences, objection report, lift report.

**Requirements.** Google Places API key; a separate sending domain + mailboxes (or a sending
service built for cold B2B email); optional licensed B2B data vendor; Open-Meteo; legal sign-off
on the §12.0 table for each country before the first send; founder calendar connected.

**Acceptance.**
- `scripts/marketing-compliance-test.ts`: refuses AI cold calls, cold SMS, UK sole-trader email,
  Canadian email without implied-consent evidence, sends after unsubscribe, sends outside quiet
  hours, sends over the frequency cap.
- `scripts/marketing-replies-test.ts`: unsubscribe/legal/out-of-office caught by rule 100%;
  reason classification ≥ 90% on a labelled set of 200 replies.
- `scripts/marketing-experiments-test.ts`: the bandit converges to the best arm on simulated
  data; the holdout never receives a send; lift says "not significant" when the CI crosses zero.
- Live: one approved 12A sequence sends 50 emails with 0 rule violations; one 12B campaign runs
  with a holdout and produces a lift report.

**Risks.** Domain reputation burns fast → separate domain, low volume, L1 approval. Learning on
tiny samples → pool across segments and report CIs. The agent "optimising" toward pushy copy →
Gate 2 and the honest-copy rules are not tunable by the bandit.

---

## 5. Sequencing (master roadmap)

| Phase | Weeks | Parts in parallel | Exit criteria |
|---|---|---|---|
| **P0 Foundations** | 1 | 10 (CI, hosting plan), 7 (DNC plan), 4D (submit Meta App Review — long lead time), 5 (start 10DLC) | CI green on every push; Meta review submitted |
| **P1 Phone-grade voice** | 1–4 | 3A, 3B, 1A | Real phone call p50 < 800 ms, books correctly |
| **P2 Channels** | 2–6 | 4A–4C, 5, 6.1 (calendar) | IG/Messenger/WhatsApp DMs answered; two-way Google/Outlook calendar |
| **P3 Self-serve + money** | 4–8 | 8 (onboarding, ROI page), 10.4 (billing), 2B | A business onboards alone and pays |
| **P4 Pilots** | 6–12 | 11, 2C, 3C, 7 | 3+ pilots live, first lift report with CI |
| **P5 Cost + scale** | 8–16 | 1B, 9, 6.2 (CRMs), 2D | Cost per conversation down ≥ 40% with no eval regression |
| **G1 Growth engine** | 2–6 | 12A.1–12A.3 (research, email at L1, reply learning), 12.x compliance module first | 50 approved sends, 0 rule violations, first objection report |
| **G2 Close + tenant marketing** | 6–12 | 12A.4–12A.5, 12B.1–12B.3 | Demos booked from outreach; one tenant campaign with a lift report |
| **G3 Ads + scale** | 10–16 | 12B.4, 12A at L2 | Ads under owner-approved budget caps; outreach auto-sends within caps |

Dependencies: Part 12 needs Part 7's rules and its own `marketing/compliance.ts` before any send; 12A.4 needs Part 6 calendar sync; 12B needs Part 2's uplift model and Part 1A personas. Part 2C needs Part 6.2 (invoice values). Part 9 needs Part 1B logs and the
Part 3B GPU host. Part 4 needs a public HTTPS URL (Part 10). Everything needs Part 7's rules.

---

## 6. How to split this across sessions

Run at most four writing sessions at once on this checkout (more than that and commits collide).
Suggested allocation:

| Session | Parts | Owns (files) | Talks to |
|---|---|---|---|
| **Voice** | 3, 9 | voice routes, `voice-turn.ts`, `delivery.ts`, `stt/`, `tts/`, `finetune/` | Brain (router/prompt), Platform (GPU host) |
| **Brain** | 1, 7 | agent runtime, providers, guardrails, memory, suppression/opt-out | everyone (contract owner for `core/types.ts`, `tools.ts`) |
| **Connectors** | 4, 5, 6 | `channels/*`, webhook routes, `integrations/*` | Brain (ingest), Owner app (settings) |
| **Product** | 2, 8, 10, 12B | `features/*` (lead side), `learning/*`, `app/{dashboard,inbox,settings}`, jobs, deploy | Brain (events), Connectors (CRM values) |
| **Growth** (optional 5th; mostly research and copy, little shared code) | 11, 12A, `marketing/*` engine | `src/server/marketing/*`, `src/app/marketing/*` | Product (12B uses the same engine), Brain (Gate 2, copy drafting) |

Rules between sessions: commit by path; announce contract changes before making them; the
contract owner (Brain) reviews any change to `core/types.ts`, `tools.ts` or `schema.ts`; keep
`TODO.md` current with `[x] [~] [!] [ ]` and the commit hash for each item.

**Kick-off prompt for a single Part** (paste under this file):

> You are the **<Part name>** session. Read §0, §2 and §3 of `docs/MASTER_PROMPT.md`, then your
> Part's section. Run `npm run doctor` and `npm test`. Check `git log -30`, `TODO.md`, and
> `ListAgents` for other sessions. Then start Phase <X>, step 1. Stay inside your "Owns" list;
> message the owner before touching anything else. Commit by explicit path with what you
> verified. Add a test suite for each feature to `npm test`. Update `TODO.md` as you go. Stop and
> ask me before: spending money, creating accounts, sending real messages/calls, pushing to
> GitHub, or anything in §2.1 that looks unclear.

---

## 7. Definition of done (every feature)

- [ ] Works through the real pipeline (ingest → brain → gates → adapter), not a side path.
- [ ] Test suite under `scripts/`, added to `npm test`, runs with `LLM_PROVIDER=scripted` and no
      Twilio/SMTP credentials.
- [ ] `npm test`, `npm run imports:test`, `next build` green.
- [ ] Relevant eval run on Claude (and voice eval for voice changes) with numbers in the commit.
- [ ] Legal check against §2.1; consent, quiet hours, suppression and AI disclosure respected.
- [ ] Multi-tenant: no hardcoded vertical, tenant id on every query.
- [ ] Shown in the owner app if the owner needs to see or act on it.
- [ ] `README.md` / `TODO.md` updated; committed by path.

---

## 8. Requirements checklist (accounts, keys, hardware)

| Item | Needed by | Status |
|---|---|---|
| Anthropic API key | Part 1 quality evals, production | user's decision |
| Twilio account, numbers, Media Streams, 10DLC/toll-free verification | Parts 3, 5 | account exists (live creds in `.env`) |
| NVIDIA GPU host | Parts 3B, 9 | not yet |
| Meta developer app + Business Manager + App Review | Part 4 | not yet |
| WhatsApp Business test number | Part 4 | not yet |
| Google Cloud + Microsoft Entra OAuth apps | Part 6 | not yet |
| Postmark/SES + object storage | Part 5 | not yet |
| Managed Postgres, web host, worker host | Part 10 | local only (Colima, :5433) |
| Stripe account | Part 10 | not yet |
| DNC registry access (US), DNCL (CA), TPS (UK) | Part 7 | not yet |
| Optional: ElevenLabs / Deepgram keys | Part 3 | user's decision |
| Legal review (US/CA/UK), privacy policy, DPA | Parts 4, 7, 11, 12 | not yet |
| Google Places API key | Part 12A research | not yet |
| Separate cold-email sending domain + warmed mailboxes | Part 12A | not yet |
| Optional licensed B2B data vendor | Part 12A | user's decision |

---

## 9. Open decisions for the owner

1. GPU host provider and budget (drives voice quality and latency on real calls).
2. Paid TTS (ElevenLabs conversational) vs self-hosted Chatterbox on the GPU.
3. Which pilot businesses, and which CRM they use (sets Part 6 order).
4. First market: US (10DLC, TCPA) vs Canada (CASL) vs UK (PECR) for the pilots.
5. Whether to keep the GitHub repo public (it is public today).
6. Outreach: which country first for cold B2B email (US is simplest; Canada needs implied-consent evidence; UK excludes sole traders), and who makes the human prospecting calls.
7. Autonomy: how long outreach stays at L1 (every send approved) before L2.
