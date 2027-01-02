# Who is ready to buy, and how growing businesses know

Researched 1 and 2 January 2027. Used by `src/server/audience/ready.ts`, which fills "Ready to buy now" on `/audience`.

Marks: **[measured]** independent or audited data. **[press]** reported by credible press. **[claim]** the company's or
seller's own figure. Most figures here are claims, and we found no independent controlled trial in home services.

## What changed

Growing firms don't pick strangers off a niche page's followers. They put something in front of many people, watch who
reacts, and go to those first. None of the ten new consumer brands we looked at was reported harvesting followers.

- Comfrt (hoodies, 2022) used creators' posts as tests: about 15 creators, later 500 [claim]
  ([Influencer Marketing Hub, 2026-08-11](https://influencermarketinghub.com/inside-the-creator-machine-behind-comfrts-viral-rise-on-tiktok/)).
- Parke (sweatshirts) went from $1M to $16M in a year and uses drop and pop-up data to plan launches [press]
  ([Glossy, 2026-11-26](https://www.glossy.co/fashion/chelsea-parke-goles-parke-glossy-50-2026/)).
- SURI (toothbrushes) asked people what they disliked, then asked buyers where they first heard of it [claim]
  ([Shopify, 2026-12-01](https://www.shopify.com/blog/suri-scaling-and-changing-consumer-habits)).
- Above + Beyond (plumbing, HVAC) reviews every unsold estimate daily: $1M from them in 2024 [claim]
  ([ServiceTitan, 2025-09-17](https://www.servicetitan.com/blog/success-story-above-beyond-field-pro)).

## The signs we use

The order, weights and half-lives in the code are our judgement, not a measured ranking.

| Sign | Rule | Why |
|---|---|---|
| Wrote and got no answer | Their message is the last one that really went, 15 minutes to 30 days old, and isn't a goodbye | True Pros: conversion 9.2% to 28.5% after AI answered enquiries [claim] ([ServiceTitan, 2026-05-15](https://www.servicetitan.com/blog/success-story-true-pros-ai-sms-agent)) |
| Visit that didn't happen | Newest visit cancelled or missed in the last 120 days, nothing booked since | Our judgement |
| Asked the price, never booked | An open enquiry up to 180 days old with a price question | Cooper Heating follows up unsold quotes at days 10, 14, 21 and 30 [claim] ([ServiceTitan, 2025-07-21](https://www.servicetitan.com/blog/success-story-cooper-heating-sms-campaign-in-marketing-pro)) |
| Due again | Yearly work 11 to 24 months ago, or the customer's own rhythm | Hoffmann Brothers: 2,900 jobs from contacting members [claim] ([Netic, undated](https://www.netic.ai/customer-stories/hoffmann-brothers)) |
| Asked about a job, never booked | An open enquiry up to 180 days old | As above |
| Repair after repair | Two or more repairs in 18 months | ServiceTitan's Replacement Predictor, no results published ([2026-04-10](https://www.servicetitan.com/blog/thought-leadership-equipment-management)) |
| Old equipment | Installed 10 or more years ago, from what they or a technician said | As above |

An online shop has no visits or quotes, so its signs come from the orders it adds on `/audience` (`src/server/audience/orders.ts`). These rules are our judgement:

| Sign | Rule |
|---|---|
| Left a checkout unfinished | 1 hour to 30 days old, nothing bought since. Only when the file marks it, as `abandoned` |
| Due to order again | Three or more orders, and 0.9 to 2 times their own usual gap since the last |
| Bought once, past the usual time for a second order | One order, 1 to 3 times the shop's usual gap ago. Needs five customers who came back |
| Regular customer who has gone quiet | Three or more orders, and more than twice their usual gap since the last, for up to a year |

Likes, follows and matching an age group are left out: they are weak signs.

## Who may be contacted

- The assistant writes only with the consent the sender already checks.
- It never phones. Marketing calls by an AI voice need the person's agreement first in the US, Canada and the UK.
- A person may ring in the US within 18 months of a job or 3 months of an enquiry, and in Canada within 18 and 6 months
  ([FTC](https://ftc.gov/business-guidance/resources/qa-telemarketers-sellers-about-dnc-provisions-tsr-0),
  [Canada's DNCL](https://lnnte-dncl.gc.ca/en/Consumer/WhoCanStillCallYou)). In the UK, screen against TPS first.
- This is our reading, not legal advice.

## Orders a shop adds

- Shopify's order export, or `email,name,order date,items,total,status`. An order number column and a phone column are optional.
- Each order is an event on its contact (`shop_order`), so erasing the person erases the orders. Adding a file again updates orders and never doubles them.
- People who opted out or were erased are left out, and no contact is made for them.
- A marketing tick in the file is ignored: it doesn't show the words the person agreed to, so it isn't consent evidence.
- 5,000 orders and 5 MB in one go. Addresses, notes and delivery phones in the file are not kept.

## New since mid-2025, not built yet

- **People sent by AI assistants.** AI visitors to US shops went from converting 38% worse than others (March 2025) to 42% better
  (March 2026) ([Adobe via TechCrunch, 2026-04-16](https://techcrunch.com/2026/04/16/ai-traffic-to-us-retailers-rose-393-in-q1-and-its-boosting-their-revenue-too/)) [measured, by a seller of analytics].
  Other studies disagree, and for home services they were 0.6% of calls in September 2026
  ([CallRail, 2026-10-23](https://callrail.com/blog/20m-calls-reveal-future-of-customer-discovery)) [claim].
- **Google's AI ringing local firms for prices.** 26% of its calls went unanswered and 49% of answered ones got no price
  ([Invoca, 2025-12-10](https://www.invoca.com/blog/google-ai-pricing-calls-study)) [claim]. It gives no customer details, so there is nobody to follow up.
- **Weather with old equipment.** ServiceTitan contacts owners of old units before heat waves; no results published
  ([2026-07-15](https://www.servicetitan.com/blog/max-webinar-what-you-need-to-know)).
- **A group left uncontacted**, to show which jobs the contact really caused. Campaigns already do this.

## Left out on purpose

Scraping followers (Meta's terms), naming anonymous website visitors (lawsuits, no proof for home services), Reddit monitoring
(public access ends March 2027), bought lists, and UK energy certificates for finding addresses (their licence doesn't allow it).
