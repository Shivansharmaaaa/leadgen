# Finding leads: what A found, and the plan (2 January 2027)

**Gap:** the product can read a business's website and suggest an approach, but nothing in it finds the businesses.

**What 18 recent Instagram reels teach** (4 watched, 11 more heard, captions of the rest):
1. One sentence in (place, kind, what to check), a list sorted by priority out.
2. Go to businesses already spending: Meta Ad Library, Google Ads Transparency Center, hiring.
3. Send something finished, not a pitch. They send a website preview; ours is the private demo page (`features/demo-kit.ts`).
4. Find people asking for it in their own words. A person reads and answers; no bot scrolls social networks.
5. Follow up; one says days 3, 5 and 7. One seller's order: visiting in person best, then LinkedIn, calls, and bulk cold email worst.
Claims in reels are the sellers' own. Scraping Google Maps or social networks breaks their terms: not for us.

**Study:** in 115,000 real sales emails, the best model picked the email that got an answer less than half the time (arXiv 2607.20471). So a person approves each message, and results decide.

**Source that works, free, business use allowed:** Overture Maps places (CDLA Permissive 2.0, Apache 2.0, CC0; keep the attribution). One map square of central Columbus gave 4,096 places, 3,061 with a website and 3,266 with a phone, in 1.6 s.
`https://overturemaps-extras-us-west-2.s3.amazonaws.com/tiles/<release>/places.pmtiles`, zoom 14, layer `place`, read with `pmtiles` 4.5.0, `@mapbox/vector-tile` 3.0.0 and `pbf` 5.2.1. Fields: `@name`, `addresses`, `phones`, `websites`, `basic_category`, `taxonomy`, `operating_status`, `confidence`. Exactly 4,096 may be a cap: check in dense areas.

**To build, on `a/find-leads` (empty so far):**
1. `src/server/marketing/find.ts`: place + radius + kind of business, and filters beyond place: has a website, independent, closed evenings, no online booking, hiring, paying for ads, newly opened.
2. Skip what is already in `prospects` and every `do_not_contact`. Read each website with `researchSite`, save with `saveFound`.
3. A "Find businesses" form on `/prospects`, results ranked, each with a button that prepares its demo page.
4. Test on one real town. Nothing is sent.

**Also unfinished:** the second danger net, on A's Mac only, in branch `a/danger-sense`: 20 of 20 unseen danger sentences caught, but 5 of 30 ordinary ones flagged. Not for merging yet.
