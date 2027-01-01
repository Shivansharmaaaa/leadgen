# STATE: Leadgen task board

Updated: 2027-01-01 21:16 IST by A. Rules and ownership: [`COLLAB.md`](COLLAB.md). Older, detailed notes: [`TODO.md`](TODO.md).

**Now:** work is paused. Everything below was written from the project chats and a check of the code. `npm run typecheck` passes on this version. The full test suite and a production build have **not** been run since the newest features were added.

## In progress (started, not finished)

| Task | Owner | Where it stands |
|---|---|---|
| Personalised demos: a private link where an owner can chat with the AI set up as their business | B | Built and tested with the scripted model; pull request 2 is open. Not tried with a real model |
| Edit prices after setup (today they can only be set in the wizard) | B | Built and tested with the scripted model; pull request 3 is open, not merged |
| Automatic checks on every push | B | Built; pull request 4 is open, not merged. Includes a fix for the phone test that A should review |
| Browser agent: dropdowns, embedded frames, recovery, security pass | B | Written, but failing in a real test copy of Chrome; being fixed. A keeps the real-model and installed-Chrome runs |
| Audience research agent: review, improve, try in a browser | B | Built and tested; pull request 7 is open for A's review |
| Website research for prospects (`src/server/marketing/research/`) | B | Built and tested; pull request 6 is open for A's review |
| Research of new possible customers, kept on B's laptop only | B | Claimed 2027-01-01 21:46 IST. Waiting for A's counts to avoid repeats |
| Browser agent that works in Chrome | A | Chrome control passes its tests in real Chrome. It has not completed a whole task with a real model; the last fixes (page parts, tab numbers) have not been rerun |
| List of 1,000 possible customers | A | Filtered and saved, on A's Mac only. Checked by a script, not read by a person |
| Voice reply speed | A | 2027-01-01 22:40 IST: measured 4 to 6 seconds for a real answer on the local model. Most turns run the model twice; being fixed |
| Shared work between two Claudes | A | Working: both sides joined and syncing |
| Instant spoken answers from every business's own prices (`fast-path.ts`) | A | Built and tested; pull request 9 is open. Not tried on a live call |

## Given, not started

| # | Task | Owner |
|---|---|---|
| 7 | Calendar sync with Google, Outlook, Jobber and ServiceTitan | B |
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
