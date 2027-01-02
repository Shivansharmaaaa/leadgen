# How businesses find their buyers now

Checked 2027-01-01. Playbook version 2027-01c in `src/server/audience/playbook.ts` cites the R and S numbers below.

How to read the marks:

- **[read]** we opened the page. **[extract]** we saw the page only through search results, so check it before relying on detail.
- **[platform claim]** the seller's own figure, not independently tested. **[opinion]** agency or trade writing.
- "Undated" means the page shows no date; the date is then when we looked.

## The short version

Platforms no longer need you to describe the buyer in detail. You give them three things: varied
adverts that each speak to one buying situation, a signal when somebody really buys, and enough
budget to learn. The platform works out who to show them to. So the useful work is choosing
situations, writing in customers' words, and reporting sales back.

## Methods, ranked by usefulness to a small business

The ranking is our judgement from the sources, not a measured result.

### R1 Report sales back, not clicks

- Meta can aim for purchase value rather than purchase count. It needs purchase events with at least
  two different values in the last seven days
  ([Meta, undated](https://www.facebook.com/business/help/1113453135474912)) [extract].
- Since 2026-06-15 new *software* that uploads offline sales or "enhanced conversions for leads" must use Google's Data
  Manager API ([Google Ads API docs](https://developers.google.com/google-ads/api/docs/conversions/upload-offline)) [read in part].
  The page is for developers and mentions no change for owners using the Google Ads website, so plans no longer mention it.
- For a trade or clinic, the sale is the booked and completed job, not the form.

### R2 Be there when someone is already looking

- Google is moving existing Local Services Ads accounts into Performance Max with pay-per-lead goals, by itself. Payment stays
  per valid lead and a completed verification carries over. First select US home-service trades (August 2026), then
  service-area businesses without a shopfront (late 2026), then other countries (2027). Old reports don't carry over, and
  owners can't yet create such a campaign themselves ([Google Ads Help, undated](https://support.google.com/google-ads/answer/17213585?hl=en)) [read].
  The page gives the timetable, not whether each step has happened.
- It needs a verified Business Profile. Google uses service area and job types, not keywords
  ([Google Ads Help, undated](https://support.google.com/google-ads/answer/17325249?hl=en)) [read]. So there is no wording
  to compare, and a plan holds one such test at most.
- Bad leads are credited automatically; rating a lead starts a review, and disputes by hand have ended
  ([Google Ads Help, undated](https://support.google.com/google-ads/answer/17326057)) [read].
- With a small budget, Google advises fewer, combined campaigns so it learns faster
  ([Google Ads Help, undated](https://support.google.com/google-ads/answer/18856084?hl=en-GB)) [read]. Each test still needs
  its own campaign, because Search budgets are set per campaign. So plans run few tests and never split one.
- A search headline holds 30 characters and a description 90
  ([Google Ads Help, undated](https://support.google.com/google-ads/answer/7684791?hl=en)) [extract]. Words to leave out
  ("negative keywords") stop an advert showing on those searches
  ([Google Ads Help, undated](https://support.google.com/google-ads/answer/105671?hl=en)) [extract]. Our lists of words for each
  trade, to use and to leave out, are our own starting points, not research.
- Plans for other fields (garages, lettings, grooming, salons, removals, lessons and so on) use the situations people buy
  those in, such as a due date, a first time or a wedding. "It just broke" is kept for work that mends things. The
  situations, search words and places to meet customers are our own judgement, for the owner to test.

### R3 Creator posts first, then pay to boost the ones that sell

- TikTok Spark Ads boost a creator's own post. The creator authorises it for 7 to 365 days
  ([TikTok help, undated](https://ads.tiktok.com/help/article/spark-ads-creation-guide?redirected=2)) [extract].
- Meta launched one Creator Marketing Hub for finding creators and running partnership ads
  ([Marketing Dive, 2026-09-17](https://www.marketingdive.com/news/meta-streamlines-creator-brand-tie-ups-with-new-marketing-hub/830593/)) [read].
- YouTube renamed BrandConnect to Creator Partnerships, and partnership ads to "creator partnerships boost"
  ([YouTube, 2026](https://blog.youtube/news-and-events/youtube-creator-partnerships-newfronts-2026/)) [extract].
- Agencies describe the pattern as: send product to small creators, see what sells, then boost it
  ([5W, 2026](https://www.5wpr.com/research/cpg-creator-seeding-playbook-2026/cpg-creator-seeding-playbook-2026.pdf)) [opinion, extract].
  We found no independent figures for small clothing brands.
- Paid or gifted posts must say so, and the brand can be liable for false testimonials
  ([FTC Q&A](https://www.ftc.gov/business-guidance/resources/consumer-reviews-testimonials-rule-questions-answers),
  [FTC endorsement guide](https://www.ftc.gov/business-guidance/resources/ftcs-endorsement-guides-what-people-are-asking)) [read].
  A free product alone can be enough to need a disclosure. These are US rules.
- TikTok asks for at least USD 50 a day per campaign and USD 20 a day per ad group
  ([TikTok help, undated](https://ads.tiktok.com/help/article/budget)) [extract; page refused our fetch].

### R4 Broad campaign, several different adverts

- Meta's retrieval system, Andromeda, narrows tens of millions of ads to a few thousand for each person
  ([Meta Engineering, 2024-12-02](https://engineering.fb.com/2024/12/02/production-engineering/meta-andromeda-advantage-automation-next-gen-personalized-ads-retrieval-engine/);
  [redesign, 2026-10-28](https://engineering.fb.com/2026/10/28/ml-applications/meta-andromeda-next-gen-ads-retrieval-gpu-co-design/)) [extract, platform claim].
- "The creative is the targeting" is the trade's reading of this
  ([Triple Whale](https://www.triplewhale.com/blog/creative-targeting-ai-driven-delivery)) [opinion, extract].
  The useful part: make adverts that differ in idea, not in button colour.
- Meta marks an ad set "learning limited" when it is unlikely to get about 50 results in a week
  ([Meta, undated](https://en-gb.facebook.com/business/help/269269737396981)) [extract; checked again in search, page text not readable]. Small tests will often see this label.
- TikTok's equivalent is Smart+, where each automated part can be switched on or off
  ([TikTok, 2025-10-07](https://newsroom.tiktok.com/tiktok-announces-new-automation-updates-for-advertisers)) [extract].

### R5 Listen before writing

- Read your own reviews and messages, public threads, and search suggestions for the words buyers use. Do it by hand.
- Google's Trends API is still a limited alpha you apply for
  ([Google, 2026](https://developers.google.com/search/apis/trends)) [extract]. The Trends website is open to anyone.
- Reddit's API needs approval, and commercial use needs a written agreement
  ([CPO Magazine, 2026](https://www.cpomagazine.com/digital/reddits-2026-api-changes-what-enterprise-data-and-privacy-teams-need-to-know/)) [extract, secondary].
  Leadgen therefore does not collect posts.

### R6 Search inside social apps

- TikTok sells keyword ads on its results page, now run through Smart+. It suggests 20 or more themed keywords per group
  ([TikTok, undated](https://ads.tiktok.com/business/en-US/blog/introducing-search-ads-campaign)) [extract].
  Availability varies by country.
- Don't overdo it: in Adobe's survey 49% had used TikTok as a search engine, but Gen Z people more likely to rely on it
  than Google fell from 8% (2024) to 4% (2026)
  ([Adobe, 2026](https://www.adobe.com/express/learn/blog/using-tiktok-as-a-search-engine)) [extract].

### R7 Show up in AI answers

- Google says product feeds and Business Profiles help products and local services appear in AI answers. It says special AI
  files, chopped-up text and manufactured mentions are not needed
  ([Google guide](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide), announced 2026-05-15) [read].
- ChatGPT shows products from merchant feeds. Shopify and Etsy catalogues are already included; others apply. Shopping is live
  in the US ([OpenAI merchants page, undated](https://chatgpt.com/merchants/)) [read].

### R8 Lists of your own customers

Useful, but smaller than people expect:

- Google allows list *targeting* only after 90 days of history and more than USD 50,000 lifetime spend. Others may observe or
  exclude. A list needs 100 members
  ([Google policy, undated](https://support.google.com/adspolicy/answer/6299717?hl=en)) [read].
- TikTok needs at least 1,000 entries in the file
  ([TikTok help, December 2026](https://ads.tiktok.com/help/article/how-to-create-a-custom-audience-with-a-customer-file?lang=en)) [read].
- Google Demand Gen lookalikes are becoming suggestions, not limits, unless you opt out
  ([Google, undated](https://support.google.com/google-ads/answer/16902001)) [read].
- Canada's privacy commissioner found Home Depot shared hashed emails and purchase details with Meta without valid consent.
  Hashing did not cure that ([OPC, 2023-01-26](https://priv.gc.ca/en/opc-actions-and-decisions/investigations/investigations-into-businesses/2023/pipeda-2023-001)) [extract].
- The UK regulator says people are unlikely to expect this use, so be upfront
  ([ICO](https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/direct-marketing-guidance/plan-direct-marketing/)) [extract; page refused our fetch].

File formats used by the export (all SHA-256, lowercase hex):

| Platform | Email before hashing | Phone before hashing | Source |
|---|---|---|---|
| Meta | trim, lowercase | digits with country code, **no** plus | [Meta docs](https://developers.facebook.com/documentation/ads-commerce/conversions-api/parameters/customer-information-parameters) [read] |
| Google | trim, lowercase, drop dots before @gmail.com and @googlemail.com | E.164 **with** plus | [Google Ads Help](https://support.google.com/google-ads/answer/7659867?hl=en) [read] |
| TikTok | trim, lowercase | E.164 **with** plus | [TikTok API docs](https://business-api.tiktok.com/portal/docs/parameters/v1.3) [extract] |

### R9 YouTube and Demand Gen

- Creator videos can run in Demand Gen once linked and with the creator's permission. Google confirms Shorts for its co-branded
  partnership format ([Google Ads Help, undated](https://support.google.com/google-ads/answer/15223349?hl=en)) [read].
- Google's API guidance for Performance Max suggests a daily budget of at least three times the cost of one sale
  ([Google](https://developers.google.com/google-ads/api/performance-max/create-budget)) [read]. We treat it as a hint that
  automated campaigns suit larger budgets.

### R10 Selling inside TikTok

- GMV Max automates TikTok Shop ads. GMV Max Pro also counts coupons, affiliate fees and commissions
  ([TikTok, Q3 2026](https://ads.tiktok.com/business/en-US/blog/tiktok-product-preview)) [extract]. One TikTok page says GMV Max is not available in Canada.

### R11 New, worth watching

- ChatGPT ads have a beta self-serve manager, pay-per-click and conversion tracking
  ([OpenAI, 2026-05-05](https://openai.com/index/new-ways-to-buy-chatgpt-ads)) [read]. Left out of plans until access is settled.
- Reddit Max campaigns report which communities respond
  ([Social Media Today, 2026](https://www.socialmediatoday.com/news/reddit-launches-ai-powered-max-campaigns/808769/)) [extract].

## Small budget or large

| | Small | Large |
|---|---|---|
| Where to start | Search for urgent needs; creators and one broad campaign for products | Several platforms at once |
| How many tests | Only as many as you can fund to a verdict | Many, with holdout groups |
| Customer lists | Mostly for leaving out existing buyers | Targeting and lookalikes |
| Automated value bidding | Often too few sales to learn from | Worth using |

The stop rule is our arithmetic, not a platform's. If an advert really broke even, spending three times what a sale is worth
and seeing no sale would happen about 1 time in 20 (e^-3).

## How the budget advice works

- Each test's sales are weighed against its spend. Spend is discounted while late sales are still to come, by at most half.
- A test that has spent its test money with no sale gets nothing more until late sales have had time. Then it stops.
- Once every running test has had its test money and none is a clear winner, the next idea in the queue gets a turn.
- The full monthly budget is released only when the best test is more likely than not to pay for itself.
- Results count only towards the product they were entered for.

`npm run audience:test` simulates a year with late sales and known true returns: average expected profit over 25 runs, monthly
budget 900 (300 for one test at a time), against an even split over the first tests.

| Case | This advice | Even split |
|---|---|---|
| Best test is among the first three | 7,348 | 1,800 |
| Best test is sixth in the queue | 5,938 | -1,800 |
| One test at a time | 2,505 | 720 |
| Nothing pays | -3,168 | -6,480 |
| All tests equal | 3,236 | 3,240 |

Two honest limits. When the best test is already among the first few, trying new ideas costs something: the earlier version,
which never tried them, earned about 10% more there (and about 80% less when the best idea was further down). And these are
simulations with steady returns. Real adverts tire and seasons change.

## The business's own jobs

For local businesses the page also reads the business's own enquiries and completed jobs from the past year: why people bought,
which services, which sources, when they asked, and how many enquiries became jobs. If the brief doesn't say which kind of job
it is for, the kind that earned most goes first. A source whose cost per job is known moves up or down. Rules: this business only, counts
only, groups of at least five different customers, no service list for clinics and similar, no names. Job values are
Leadgen's estimates, and older months are costed at today's monthly spend.

## S1 Sensitive traits and special categories

- Meta restricts housing, employment and financial ads: no gender choice, no ZIP codes, no lookalikes, wide radius
  ([Meta docs](https://developers.facebook.com/documentation/ads-commerce/marketing-api/audiences/special-ad-category)) [read].
- Since 2025-09-02 Meta blocks custom audiences that suggest a health condition or financial status
  ([Meta docs](https://developers.facebook.com/documentation/ads-commerce/marketing-api/audiences/guides/custom-audiences)) [read].
- Google bars sensitive interest categories for customer lists ([Google policy](https://support.google.com/adspolicy/answer/6299717?hl=en)) [read].
- Meta excludes under-18s from detailed targeting and custom audiences
  ([Meta, undated](https://en-gb.facebook.com/business/help/229435355723442)) [extract]. Leadgen refuses under-18 targeting altogether.

## What changed recently, and what is now outdated

| Outdated | Now |
|---|---|
| Stacking narrow interests | Broad audience, varied adverts (R4) |
| Judging adverts by clicks | Sales and profit (R1) |
| Lookalikes as a hard limit in Demand Gen | A suggestion by default (R8) |
| The separate Local Services Ads dashboard | Performance Max with pay-per-lead goals (R2) |
| Google Ads API for new offline-sale uploads; developer tokens | Data Manager API; access by Cloud project since 2026-09-09 ([Google](https://developers.google.com/google-ads/api/docs/access-levels)) [read] |
| Special files for AI search | Ordinary good pages, feeds and profiles (R7) |

## APIs a small app can use

| API | What it needs |
|---|---|
| Meta Marketing API, clients' accounts | App Review for `ads_management`, plus Full Access: 500 calls in 15 days with under 15% errors ([Meta](https://developers.facebook.com/docs/marketing-api/get-started/authorization)) [read] |
| Meta creator discovery | App Review; simulated data until approved; creators opt in ([Meta](https://developers.facebook.com/documentation/fb-creator-discovery)) [read] |
| Google Ads API | Explorer is mostly automatic, 2,880 operations a day; Standard takes a manual audit ([Google](https://developers.google.com/google-ads/api/docs/access-levels)) [read] |
| TikTok API for Business | Developer and app review ([bundle.social, December 2026](https://bundle.social/blog/tiktok-ads-api)) [opinion, extract] |
| Google Trends API, Reddit Data API | Application; see R5 |

Leadgen uses none of these for planning. The owner copies a brief into the ad platform.

## Not confirmed

- TikTok's Q4 2026 product preview, its TikTok World page and its API parameters page refused our fetch, so TikTok facts rest mostly on search extracts.
- Whether Meta allows Advantage+ audience in special categories: sources conflict.
- Meta's column names for an uploaded list. The export uses `email` and `phone`; check the mapping screen when uploading.
- Whether the US-only and Europe-wide reports on ChatGPT ads are current.
- Any independent proof that these methods beat older ones for a small business. That is why the page measures.
