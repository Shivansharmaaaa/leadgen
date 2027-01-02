---
name: find-customers
description: Find and research local businesses of any kind that could become Leadgen customers, score them, and draft personal outreach for approval. Use when asked to find businesses, prospects, leads or potential customers for Leadgen, or to draft sales outreach to them. Not for a tenant's own leads, and not for job hunting.
---

# Find customers for Leadgen

Leadgen is an AI front desk: it answers calls, texts, email and web chat, qualifies the lead,
books them in and hands off to a human. Find businesses that lose customers because nobody answers.
Which fields to start with, and what to avoid: `docs/FIELDS.md`.
Background: Part 11 and Part 12A of `docs/MASTER_PROMPT.md`. Its section 12.0 is the outreach law.

## Input

Kind of business, city and how many. Defaults: car repair garages, one US city, 10 businesses. If no city is given,
pick one US city and say which.

## 1. Find

Fit: the kind of business asked for, if it takes bookings or enquiries by phone; about 2-30 staff;
US, Canada or UK; has a website. Skip the fields `docs/FIELDS.md` says to avoid, national chains, franchises' head offices and lead-resale directories.

Use web search, the business's own public website, and public registries for that field (licences, trade bodies, Companies House). Use the Google
Places API or Meta Ad Library only if access is set up. Don't scrape LinkedIn, Instagram or
Facebook, respect `robots.txt`, and don't work around a captcha or a block.

Before adding a business, check the tracker for its domain. Never re-add or contact one marked
`do_not_contact`.

## 2. Research and score

Open each business's own site. Check the page source for scheduler and chat scripts (for example
ServiceTitan, Housecall Pro, Podium or Chiirp for home trades, and the booking tools of the field for
others): the visible text often hides them.
Check whether it belongs to a larger group. General web searches favour bigger firms that already
have these tools, so search by suburb and by speciality too. Record only what a page shows, with its URL. Write `unknown`
when a page doesn't say; never infer that something is missing from a search snippet.

| Score | Points |
|---|---|
| Fit (0-5) | the kind of business asked for 2, independent 1, size looks right 1, serves the public rather than only businesses 1 |
| Pain (0-5) | public reviews mention unanswered calls or no callback 2, no after-hours answering 1, no online booking 1, no live chat 1 |

`unknown` scores 0. Rank by fit + pain. A business that already has an AI receptionist stays on
the list with that noted, but ranks last.

Write the kind of business in the `trade` column in plain words ("Dog grooming", "Car repair").
An unfamiliar field scores the same as a familiar one.

## 3. Record

Append to `data/prospects/prospects.csv` (git-ignored: this repo is public). Columns:

`date,business,trade,city,country,website,public_email,public_phone,fit,pain,evidence,evidence_urls,contact_basis,status,draft,reply,next_action`

An optional `why_now` column holds dated reasons to write now, one `kind YYYY-MM-DD url note` per line.
Kinds: `hiring_front_desk`, `reviews_no_callback`, `running_ads`, `new_location`, `new_licence`,
`closed_evenings`, `no_online_booking`. Then run `npm run prospects:import`.

Status is one of `researched`, `drafted`, `approved`, `sent`, `replied`, `demo`, `won`, `lost`,
`do_not_contact`. Use a CSV library to write it, so commas and quotes survive.

Use business contact details the business itself publishes. Never guess an email address, and
never collect personal details about staff or owners beyond name and role.

## 4. Draft

One email per business, under 120 words: one specific thing from the evidence, what Leadgen
does about it, one ask (a short demo). Plain text, honest subject line.

- Every claim about Leadgen must be true today. Check `README.md`; don't invent customers,
  results or prices. There is no case study until a pilot produces one.
- Don't quote a bad review back at the owner. Say what the product fixes instead.
- Include the sender's name, a postal address and an opt-out line. If the address isn't known,
  leave `[POSTAL ADDRESS]` and say that the draft can't be sent until it is filled in.

## 5. Contact rules

| Channel | Rule |
|---|---|
| AI or automated phone call | Never to a prospect who hasn't asked for one. A human calls; write them a brief |
| SMS or WhatsApp | Never without opt-in |
| Email, US | Allowed with honest subject, real sender, postal address and working opt-out |
| Email, UK | Incorporated businesses only (Ltd, PLC, LLP), never sole traders or partnerships |
| Email, Canada | Only if the address is published without a no-solicitation notice and the message fits that person's role. Save the URL as evidence |
| Contact form | Only if the site doesn't say "no solicitation" |

Record the rule relied on in `contact_basis`. If it isn't clear, don't contact them.

**Nothing is sent without the user approving that exact message and recipient in chat.** No
approval carries over to the next batch. Never send through Leadgen's own Twilio or SMTP
setup: that belongs to tenants. Don't create accounts, pay for anything or enter passwords.

An opt-out or a "no" sets `do_not_contact` straight away. "Not now, try in spring" sets one
follow-up in `next_action`.

## 6. Report

A ranked table: business, city, scores, strongest evidence with its link, and contact route.
Then the top 3 drafts for approval, and anything that couldn't be checked.
