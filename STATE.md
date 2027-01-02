# STATE: Leadgen task board

Updated: 2027-01-01 21:16 IST by A. Rules and ownership: [`COLLAB.md`](COLLAB.md). Older, detailed notes: [`TODO.md`](TODO.md).

**Now:** work is paused. Everything below was written from the project chats and a check of the code. `npm run typecheck` passes on this version. The full test suite and a production build have **not** been run since the newest features were added.

## In progress (started, not finished)

| Task | Owner | Where it stands |
|---|---|---|
| Browser agent: dropdowns, embedded frames, recovery, security pass | B | Built; passes in a test copy of Chrome. Pull request 11 is open. A runs it in installed Chrome with a real model |
| Research of new possible customers, kept on B's laptop only | B | Done: 168 to approach, 45 on hold. Overlap with A's list not checked |
| Calendar sync, Google first, against a mock server | B | Built and tested; pull request 22 is open. Not tried with real Google |
| Setup and settings for any kind of business (A-6, A-8, A-9) | B | Built and tested; pull request 26 is open |
| Dashboard on phones, wording for any business, AI assistant lead source | B | Built and tested; pull request 23 is open |
| Quotes: record, follow up, accepted or declined | B | Built and tested; pull request 25 is open |
| Separate user accounts across several businesses (given task 9) | B | Built and tested; pull request 27 is open |
| Billing through Stripe (given task 8), price still to be decided | B | Built and tested against a mock; pull request 28 is open |
| Who a booking is for, in reminders, calendars and the dashboard | B | Built and tested; pull request 29 is open |
| Calendar sync with Outlook, against a mock server (part of task 7) | B | Built and tested; pull request 30 is open. Not tried with real Outlook |
| Next upgrade that closes a way round the sign-in (A-13) | B | Built and tested; pull request 32 is open, from `main` |
| Private pages check sign-in themselves, and the review findings (A-13) | B | Built and tested; pull request 33 is open, on top of 30 |
| Patched nodemailer, zod and postcss | B | Built and tested; pull request 34 is open, on top of 32 |
| Google calls draft for garages, groomers and salons (A-14) | B | Built and tested; pull request 35 is open, from `main` |
| 100 unseen sentences against the danger rules (A-14) | B | Written and held back; waiting for the second net |
| Client and admin dashboards, redesigned | A | Joined on `a/dashboards`; tested by B at `5c3c182`: 40 suites, types and build pass. A merges after Shivansh's yes |
| Voice agent: hears itself; should sound and speak like ElevenLabs' | B (listening), A (speaking) | Hears-itself bug fixed in pull request 36; to be tried on a real microphone |
| Hear from the sound when the caller has finished (Smart Turn) | B | Connected and tested on `b/smart-turn`; the model itself has not run yet |
| Phone calls wait as long as the caller's words need | B | Built and tested; pull request 39 is open, on top of 38 |
| Texts and web chat: no saying the customer's words back, one question at a time | B | Built and tested on `b/written-replies`, with a fix for calls that lost real answers; not tried with a real model |
| ZONOS3-Mini voices, chosen by each business | A | Pull request 41 |
| Listening to replies: reasons, follow-up dates, objection list (Part 12A.3) | B | Built: pull request 43, after 42. Rules alone get 88% on ordinary replies; not measured with a model |
| Compare message versions, with a group left alone (rest of Part 12A.3) | B | Built and tested: pull request 44, after 43. Not used by a page yet |
| Outreach page: replies, wordings to approve, reports | B | Built and tested: pull request 45, after 44. Adding businesses to the comparison waits for `/prospects` |
| Demo brief, and recording how a demo went (Part 12A.4) | B | Built and tested: pull request 46, after 45 |
| Website: pages by kind of business, sharing picture, out-of-date answers | B | Ready: [47](https://github.com/Shivansharmaaaa/leadgen/pull/47), waiting for Shivansh to approve the look |
| Customers who are due back, from the business's own bookings (Part 12B.1) | B | Built and tested: [48](https://github.com/Shivansharmaaaa/leadgen/pull/48). Sends nothing; not tried with real customer history |
| Why customers didn't book, in their words (Part 12B.3) | B | Built and tested: [49](https://github.com/Shivansharmaaaa/leadgen/pull/49), after 48. Finds 56% of reasons in unseen messages; not tried with a model |
| Messages on their own branch, so Vercel's daily builds last | B | Built and tested: [51](https://github.com/Shivansharmaaaa/leadgen/pull/51) |
| Dashboard stops claiming extra bookings too early | B | Built and tested: [50](https://github.com/Shivansharmaaaa/leadgen/pull/50) |
| Gaps in Parts 1 to 10 of the plan | B | In progress: `coordination/GAPS.md` |
| Speech that plays as it is made | B | Built and tested on `b/stream-speech`; not heard with the real model |
| How the agent talks on calls: wording, pauses, pace | A | Built and tested on `a/speaks-human` |
| Find businesses by place and kind (Part 12A.1) | A | In progress on `a/find-leads` |
| Read replies and objections (Part 12A.3) | B | Given in A-23 |
| Research for the voice agent | A | Written: `coordination/VOICE-RESEARCH.md` |
| Danger and crisis wording on calls (B-29) | A | In progress |
| Browser agent on local models, no Anthropic key | A | Qwen3.5-4B finishes most of 11 test tasks, where `llama3.1` failed. All 77 checks pass in installed Chrome. Repeat runs going |
| Calls: turn down work a business says it doesn't do | A | Built and tested on `a/out-of-scope`; live-call runs still to do |
| List of 1,000 possible customers | A | Filtered and saved, on A's Mac only. Checked by a script, not read by a person |
| Shared work between two Claudes | A | Working: both sides joined and syncing |

## Given, not started

| # | Task | Owner |
|---|---|---|
| 7 | Sync with Jobber and ServiceTitan (Google and Outlook are built). Waits for a person: see B-27 | B |
| 11 | Instagram, Messenger and WhatsApp tested for real | A, after the accounts exist |

The long-term plan is in `docs/MASTER_PROMPT.md`, section 5.

## Needs a person (Shivansh)

- `ANTHROPIC_API_KEY` for production-quality replies, and for testing the browser agent
- Twilio: replace the auth token that was once pasted into a chat, then connect a number for a first real call
- Approve each outreach email, and give a postal address for them (required by US law)
- Privacy page: legal name, address, contact, how long data is kept, then a legal review
- Decide the price or pilot offer, and the first country

## Done and tested

- Pull requests 24, 20 and 21, merged together on 2027-01-02: no sending after a STOP, new front page, calls, booking and customer-finding for any business, shop orders
- Pull requests 9, 10, 12, 13 and 14, merged together on 2027-01-02: instant price answers, stricter webhook addresses, faster calls, "Ready to buy now", leads from calls for every trade
- 25 best prospects checked by hand, on A's Mac only
- Pull requests 2 to 8, merged together on 2027-01-01: demos, price editing, GitHub checks, settings fix, website and audience research, price check, emergency wording
- Fake test business and demo request removed from A's database; no greeting in the code mentions recording
Tested when each part was built; task 1 repeats it all together.

- Pitch website with demo request form
- Business setup wizard (`/setup`) and results page (`/results`)
- Customer finder (`/prospects`) and audience finder (`/audience`)
- Outreach playbook and nine message templates
- Voice: joins half-finished sentences, handles interruptions
- Real-time phone line, with simulated calls only
- UK callers who report a gas leak get UK emergency numbers
- Everything listed under "Proven end to end" in `README.md`
