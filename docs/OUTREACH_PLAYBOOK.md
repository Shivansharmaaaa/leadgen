# Outreach playbook: finding Leadgen's first customers

Researched 1 January 2027. The methods are ranked for one founder with little money and a 10-15
day goal. Nothing here is a promise: no source shows a reliable way for a new AI receptionist to
win trades customers in two weeks. The law in `MASTER_PROMPT.md` section 12.0 applies to all of it.

Drafts for most of these are in `src/server/marketing/plays.ts`. A person approves and sends each one.

**How to read the evidence.** "Vendor claim" means the source sells something the number supports.
Links marked (s) were read only as a search summary, because the page refused our reader or wasn't
opened. Open those yourself before relying on a detail.

## What the research changes

1. **"You're missing calls" is no longer a fresh pitch.** In one vendor's test of 99 trades firms in
   South Carolina, 14 already answered with an AI ([Tradavox](https://gettradavox.com/research/after-hours-calls),
   Dec 2026, vendor claim). Jobber also [sells its own](https://getjobber.com/features/ai-receptionist/) (s).
   Lead with something specific to the business.
2. **Small and hand-picked beats big and scraped.** In 70 public founder stories, campaigns under 50
   hand-picked messages reported 14-58% replies, and 300+ generic ones about 1-1.6%
   ([Lead Scorer](https://lead-scorer.com/blog/how-founders-get-first-customers-2026), Aug 2026,
   vendor claim). These are mostly winners telling their story, and mostly not trades.
3. **The newest opening is Google phoning businesses itself.** See number 3.

## Before any outreach

- **Can Leadgen take a real call for a customer?** The README lists the phone channel as coded but
  needing credentials. Until it is live, offer a demo, not a start date.
- **A postal address.** US law requires one in every sales email. A registered PO box or private
  mailbox counts ([FTC](https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business)).
- **One demo recording** under 90 seconds that opens with "This is a demo".
- **A price or pilot offer you can say out loud.** None is set in the files read for this.

## The ranked top 10

### 1. Small batches timed to a fresh event
- **What:** Write to 5-10 businesses a day that have just done something relevant: posted a
  front-desk job, opened a branch, or started running ads.
- **Why now:** Email vendors blame falling replies on a flood of generic AI-written mail. A true, recent reason is harder to ignore.
- **How new:** Common in software sales. We found no example for receptionist jobs at trades firms.
- **Effort and cost:** 15-20 minutes each. Free.
- **First step today:** Search job boards for "HVAC dispatcher" or "plumbing receptionist" in one
  metro area and list ten live posts.
- **Evidence:** Lead Scorer above. A [hiring playbook](https://www.leadgrow.ai/playbooks/hiring-based-campaigns) (s)
  claims 2-3 times the usual replies but warns that hiring can be a noisy signal (2026, vendor claim).
- **Confidence:** Medium.

### 2. A private demo made for each business
- **What:** Record the AI taking a practice call as their business, using only their public website.
  Label it a demo and offer to send it.
- **Why now:** It answers "does it work for us?" before a meeting.
- **How new:** Getting crowded. Several tools now generate these from a website. A recording you
  checked by hand is still uncommon.
- **Effort and cost:** 30-45 minutes each. Free if recorded locally. A call-in number costs money.
- **First step today:** Make one for the best-scored business in `data/prospects/prospects.csv`.
- **Evidence:** Avenue, an Australian booking tool for trades, says sales opened up when its demo
  carried each shop's own branding ([Profitable Founder](https://www.profitablefounder.xyz/blog/door-to-door-saas-sales),
  Sep 2026, a founder's story with no conversion rate). The team already had 70+ agency clients.
- **Confidence:** Medium.

### 3. The "Google is phoning you" check (the least-known idea here)
- **What:** Google's AI phones US businesses for its users to ask about prices and openings. Offer
  owners a free one-page check: is their profile right, and where do they turn the calls on or off?
- **Why now:** Google named home repair in its [May 2026 announcement](https://blog.google/products-and-platforms/products/search/search-io-2026/).
  In November it also added booking links in AI Mode, through partners such as Jobber
  ([Search Engine Journal](https://www.searchenginejournal.com/google-ai-mode-home-services-booking-quote-links/595871/)).
- **How new:** The feature is new to home repair. Marketing agencies already blog about it, so it
  isn't secret. We found nobody using it as a first contact for a product like this.
- **Limits:** US only, and not in Indiana, Louisiana, Minnesota, Montana or Nebraska
  ([Google help](https://support.google.com/business/answer/16190256?hl=en), undated). Leadgen has not been
  tested with a Google call, and it can't put a business into AI Mode booking. Don't claim either.
- **Effort and cost:** Half a day to write the page, then 10 minutes each. Free.
- **First step today:** Read Google's help page and draft the one-page check.
- **Confidence:** High that the feature exists. Low on whether it wins customers: test it on 15.

### 4. Founder phone calls
- **What:** You phone, say it's a sales call, and ask who answers when everyone is on a job.
- **Why now:** It reaches owners who ignore email, and you hear real objections the same day.
- **How new:** Old. It ranks here because it gives the fastest answers.
- **Effort and cost:** 15 calls in about 90 minutes. Call charges only.
- **First step today:** Pick 15 numbers and run the do-not-call checks listed below.
- **Evidence:** Thin. One vendor reports reaching someone on only 10-15% of calls to main business lines
  ([NeverMiss](https://nevermisshq.com/blog/ai-cold-caller-hvac-outbound-build), Apr 2026, vendor claim).
  It used an AI caller. **Don't copy that.**
- **Confidence:** Medium for learning, low for sales.

### 5. In person: people you know, trade counters, association meetings
- **What:** Ask everyone you know for one trades owner. Then ask a supply-house manager for a quiet
  hour near the counter, and go to a local contractors' meeting.
- **Why now:** Every rival can send email. Few can stand at a counter in your town.
- **How new:** Old and uncrowded.
- **Effort and cost:** Half a day each. Travel, plus $0-45 for a meeting.
- **First step today:** Message ten people you know. Find the nearest PHCC or ACCA chapter (US), or
  trade association (Canada, UK).
- **Evidence:** Avenue's founders won early customers door to door (above). Example meetings:
  [Connecticut PHCC](https://www.ct-phcc.org/) on 6 January ($45) and 12 January. Ask whether
  non-members may attend. [AHR Expo](https://www.ahrexpo.com/faq) (s) is in Chicago on 25-27 January,
  with free badges until 23 January, but it falls after this plan and travel isn't free.
- **Confidence:** Medium-high if you live near these businesses. Not usable if you don't.

### 6. Newly licensed contractors
- **What:** Use a state's open licence data to find new firms, which have no office staff yet.
- **Why now:** Washington's file is [updated three times a day](https://data.wa.gov/Labor/L-I-Contractor-License-Data-General/m8qx-ubtq) (s).
- **How new:** Lesser-known, not secret: several sellers already offer feeds of new licences.
- **Limits:** New firms have few calls and little money. Many numbers are personal mobiles. Check
  each state's terms for sales use; we couldn't confirm Washington's.
- **Effort and cost:** 2 hours to set up, then 15 minutes a day. Free in some states.
- **First step today:** Open the Washington file and filter for recent HVAC, plumbing and electrical licences.
- **Confidence:** Medium on the data, low on sales.

### 7. Small agencies that already serve trades firms
- **What:** Ask a local web, ads or bookkeeping firm for one introduction, not a reseller deal.
- **Why now:** The ads they run are wasted if nobody answers the phone.
- **How new:** Crowded. Many AI receptionist sellers advertise [partner commissions](https://www.voice-dash.com/blog/voice-ai-reseller-program) (s).
- **Effort and cost:** 20 minutes each. Commission only if you agree one.
- **First step today:** List ten agencies with trades clients on their own sites.
- **Evidence:** Only vendor pages. In the 70 stories, one first customer came from a partnership.
- **Confidence:** Low inside two weeks, better over two months.

### 8. Trade communities and small creators
- **What:** Be useful in one owner community. Offer one small podcast an honest story, such as what
  you learned from 50 owners about their phones.
- **Why now:** Communities were the largest source of first customers in the 70 stories (34%), but
  that sample leans towards software sold to developers.
- **How new:** Old. Most people do it badly.
- **Limits:** Rules are strict. One tracker says [r/hvac's rules are unclear on promotion](https://www.threadotter.com/subreddit-rules/hvac)
  and to ask the moderators first. HVAC-Talk restricts advertising. Read the live rules.
- **Effort and cost:** 20 minutes a day. Free. Sponsorship isn't worth buying yet.
- **First step today:** Read the rules of three groups. Listen to one episode of
  [Owned and Operated](https://podcasts.apple.com/us/podcast/owned-and-operated-a-plumbing-electrical-and/id1560999545) (s).
- **Confidence:** Low inside two weeks, medium later.

### 9. Pages that AI assistants can quote
- **What:** Publish three plain pages that answer buyers' questions, such as "How do I answer calls
  when I'm on a job?" Include limits and who it doesn't suit.
- **Why now:** Owners can ask an assistant instead of searching.
- **How new:** Talked about everywhere, rarely done well.
- **Evidence:** In 19,698 citations, ChatGPT leaned on companies' own pages, Claude and Perplexity on
  review directories, and Google AI Mode on Reddit and YouTube
  ([Forty Questions](https://fortyquestions.io/what-ai-assistants-read), Dec 2026, vendor claim, not trades).
- **Effort and cost:** One day. Free once the site is live.
- **First step today:** Write down the five questions owners ask you most.
- **Confidence:** Low inside two weeks. It builds slowly.

### 10. Founder-led short video
- **What:** 30-60 second clips of the AI handling a hard practice call, including its mistakes.
- **Why now:** A working demo is easy to understand on video, and it can be reused in methods 1-5.
- **How new:** Crowded.
- **Evidence:** We found no first-hand account of short video bringing trades customers to a tool like this.
- **Effort and cost:** 1 hour each. Free.
- **First step today:** Record one clip using an invented business name.
- **Confidence:** Low for sales, useful as proof.

## 14 days, one person

About 4 hours a day. Email limit: 10 a day, each approved and sent by hand.

| Day | Do this | Done when |
|---|---|---|
| 1, Sat 2 Jan | Choose one metro area and one trade. Settle the postal address and pilot offer. Message ten people you know. | Offer fits in two sentences |
| 2, Sun 3 Jan | Make the demo recording. Write the Google one-page check. | Both checked by a second person |
| 3, Mon 4 Jan | Research 20 businesses with `find-customers`. Record the event, source link and contact basis. | 20 rows, 10 drafts |
| 4, Tue 5 Jan | Send 5 event emails. Make 10 calls. Ask one association if you may attend. | Every answer written down |
| 5, Wed 6 Jan | Send 5 Google-check emails (US). Make 10 calls. | Same |
| 6, Thu 7 Jan | Visit a trade counter with permission, or make 15 calls. | Five real conversations |
| 7, Fri 8 Jan | Make 3 private demos for the best prospects and offer them. | Three offers sent |
| 8, Sat 9 Jan | Count replies by method. Drop the weakest opening. Fix the demo's worst mistake. | One change made |
| 9, Sun 10 Jan | Rest, or publish one answer page and one clip. | |
| 10, Mon 11 Jan | Follow up once on days 4 and 5. Research 15 more with the best event type. | 15 rows |
| 11, Tue 12 Jan | Send 10 emails. Make 10 calls. Go to a meeting if one is near. | Every answer written down |
| 12, Wed 13 Jan | Run demos. Ask five agencies for one introduction. | |
| 13, Thu 14 Jan | Run demos. Ask each interested owner for a pilot start date. Make 10 calls. | A yes, a no or a date |
| 14, Fri 15 Jan | Review the numbers below. Pick one method for the next two weeks. | Decision written down |

**Count:** contacted, replied, real conversations, demos, pilots agreed, and the reason for each no.
The plan comes to about 28 first emails and 55 calls or more. That is enough to compare openings roughly, not to prove a rate. If nobody has
agreed to a demo after 25 emails and 30 calls, change the offer or the trade, not the wording.

**A sensible goal** is 15 real conversations and 3 demos. One pilot would be a good result.

## What to avoid

| Avoid | Why |
|---|---|
| AI or recorded voices on cold calls | The FCC [treats AI voices as artificial voices](https://www.fcc.gov/document/fcc-confirms-tcpa-applies-ai-technologies-generate-human-voices) (s), so consent comes first (Feb 2024) |
| Cold texts or WhatsApp | Needs opt-in, by our own rule in all three countries |
| Big scraped email lists | One founder emailed 800+ plumbers and got [no replies](https://itteba.substack.com/p/i-emailed-800-plumbers-and-got-0) (Jul 2025) |
| Automation on Instagram, Facebook, TikTok or LinkedIn | Breaks their terms and risks the Meta app |
| Posing as a customer, fake emergencies, fake reviews or engagement | Dishonest, and it wastes an emergency line |
| Another missed-call study | Several rivals published one in 2026. Use your own numbers only in conversation |
| Calling during a freeze or storm | Owners are at their busiest. Call the week after |
| ChatGPT ads now | No upfront commitment ([OpenAI](https://help.openai.com/en/articles/20001210-creating-campaigns-for-chatgpt-ads)), but one B2B test spent [$1,470 for 259 clicks and no enquiries](https://www.windmillstrategy.com/chatgpt-ads-b2b-industrial-manufacturing-pilot/) (Jul 2026). The US minimum is [$25 a day](https://help.openai.com/en/articles/20001413-daily-budgets-and-spending-limits-for-chatgpt-ads) (s) |
| Software marketplaces now | ServiceTitan wants certification and [annual dues up front](https://www.servicetitan.com/legal/app-marketplace-program-guide) (Nov 2025). Return after the first pilots |

## The law, in brief

This is not legal advice.

| | Email | Phone, by a person |
|---|---|---|
| **US** | Business email isn't exempt. True sender and subject, say it's an ad, postal address, opt-outs honoured within 10 business days. Up to $53,088 per email ([FTC](https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business)) | [Most sales calls to a business are exempt](https://www.ftc.gov/business-guidance/resources/qa-telemarketers-sellers-about-dnc-provisions-tsr-0) from the federal Do Not Call rules. Check mobiles and state law |
| **Canada** | Only if the business published the address, with no "no unsolicited email" notice, and the message fits the person's role. You must be able to prove it ([CRTC](https://crtc.gc.ca/eng/com500/guide.htm)) (s) | Business calls are exempt from the national list, but you [must still register](https://crtc.gc.ca/eng/phone/telemarketing/biz.htm) (s). Registration is free |
| **UK** | Companies and LLPs only. Sole traders and ordinary partnerships need consent. An email address doesn't show which one it is ([ICO](https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/business-to-business-marketing/)) (s) | Screen against both TPS and CTPS, and your own list (ICO, same page) (s) |

## What we couldn't confirm

- **Where you can travel.** Method 5 assumes you live near US, Canadian or UK trades firms. If not, move
  methods 3 and 4 up, and check the rules and cost of calling from abroad.
- **Current wording on the FCC, CRTC and ICO sites.** They refused our reader, so those points come from search
  summaries. Vendor blogs report FCC changes to how consent is withdrawn from November 2026; we didn't verify them.
- **Google's AI meeting another AI.** We found no report of its caller reaching an AI receptionist. One report
  also says it's unclear whether the opt-out covers calls placed from Google Maps.
- **Trades-specific reply rates.** None found for hiring events, private demos or Google checks. Reddit
  threads and Facebook groups didn't appear in our searches, so owners' own views are missing.
- **Which communities owners use most,** and the live promotion rules of each one.
- **Jobber's and Housecall Pro's listing rules,** and Jobber's AI receptionist price: its own pages were
  reported as showing both $29 and $99 a month.
