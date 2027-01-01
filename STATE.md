# STATE: Leadgen task board

Updated: 2027-01-01 21:16 IST by A. Rules and ownership: [`COLLAB.md`](COLLAB.md). Older, detailed notes: [`TODO.md`](TODO.md).

**Now:** work is paused. Everything below was written from the project chats and a check of the code. `npm run typecheck` passes on this version. The full test suite and a production build have **not** been run since the newest features were added.

## In progress (started, not finished)

| Task | Owner | Where it stands |
|---|---|---|
| Browser agent: dropdowns, embedded frames, recovery, security pass | B | Built; passes in a test copy of Chrome. Pull request 11 is open. A runs it in installed Chrome with a real model |
| Research of new possible customers, kept on B's laptop only | B | Done: 168 to approach, 45 on hold. Overlap with A's list not checked |
| Follow-ups from A-3: webhook addresses, Canadian emails, onboarding test | B | Built and tested; pull request 10 is open |
| Calendar sync, Google first, against a mock server | B | Claimed 2027-01-01 22:45 IST |
| Browser agent on local models, no Anthropic key | A | One full run in installed Chrome passed all 77 checks; a later one failed 3 on an overloaded Mac and is being repeated. `llama3.1` can't finish a task; Qwen3.5-4B is next |
| List of 1,000 possible customers | A | Filtered and saved, on A's Mac only. Checked by a script, not read by a person |
| Voice reply speed | A | 2027-01-01 23:23 IST: pull request 12 is open. Typical reply 2.4 to 2.8 s against 3.2 s, 98 of 111 test calls against 93, on the local model. Not tried on a real call |
| Shared work between two Claudes | A | Working: both sides joined and syncing |
| Instant spoken answers from every business's own prices (`fast-path.ts`) | A | Built and tested; pull request 9 is open. Not tried on a live call |

## Given, not started

| # | Task | Owner |
|---|---|---|
| 7 | Calendar sync with Outlook, Jobber and ServiceTitan, after Google | B |
| 8 | Billing | B |
| 9 | Separate user accounts across several businesses | B |
| 11 | Instagram, Messenger and WhatsApp tested for real | A, after the accounts exist |

The long-term plan is in `docs/MASTER_PROMPT.md`, section 5.

## Needs a person (Shivansh)

- `ANTHROPIC_API_KEY` for production-quality replies, and for testing the browser agent
- Twilio: replace the auth token that was once pasted into a chat, then connect a number for a first real call
- Approve each outreach email, and give a postal address for them (required by US law)
- Privacy page: legal name, address, contact, how long data is kept, then a legal review
- Decide the price or pilot offer, and the first country

## Done and tested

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
