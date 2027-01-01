/**
 * The rules an audience plan is built from. Every rule names the section of
 * docs/AUDIENCE_RESEARCH.md it rests on; change the doc and the version together.
 *
 * Segments describe a situation someone buys in, never a trait of a person.
 * They are guesses for the owner to test, and the page says so.
 */
export const PLAYBOOK_VERSION = "2027-01";

export const KINDS = {
  online_store: "Online shop (ships products)",
  local_service: "Local service (goes to the customer)",
  local_place: "Local place (customers come in)",
} as const;
export type Kind = keyof typeof KINDS;

export type Channel = {
  name: string;
  /** False for work that costs time rather than ad spend: it is listed, never budgeted. */
  paid: boolean;
  method: string;
  why: string;
  signal: string;
  source: string;
};

export const CHANNELS = {
  google_search: {
    name: "Google Search", paid: true, source: "R2",
    method: "One Search campaign on words people type when ready to buy. Keep it combined, not split into many small campaigns.",
    why: "These people are already looking, so a small budget is not spent on creating the need.",
    signal: "Send back the sale, or the booked and completed job with its value, not the form fill. New set-ups use Google's Data Manager.",
  },
  google_local: {
    name: "Google local lead ads", paid: true, source: "R2",
    method: "Local Services Ads, now moving into Performance Max with pay-per-lead goals. Check your trade and area are eligible and finish verification.",
    why: "You pay for a call or message rather than a click, at the top of a local search.",
    signal: "Mark which leads became completed jobs, and their value.",
  },
  meta_broad: {
    name: "Instagram and Facebook", paid: true, source: "R4",
    method: "An Advantage+ campaign with a broad audience. Each advert speaks to one buying situation; the platform finds who responds.",
    why: "The advert does the sorting, so different ideas matter more than detailed audience settings.",
    signal: "Send purchases or completed jobs, with their value, through the Conversions API.",
  },
  tiktok_creator: {
    name: "TikTok creators, then Spark Ads", paid: true, source: "R3",
    method: "Send the product to a few small creators or pay for a post, disclosed as such. Boost only the posts that bring sales, as Spark Ads.",
    why: "People see it used by someone they chose to follow, and you pay to spread only what has worked.",
    signal: "Send completed payments with their value through the Events API, and give each creator their own code.",
  },
  tiktok_search: {
    name: "TikTok Search Ads", paid: true, source: "R6",
    method: "Keyword ads on TikTok's results page, 20 or more related phrases in a group. Check it is offered in your country.",
    why: "It reaches people comparing products by video.",
    signal: "Send completed payments with their value through the Events API.",
  },
  youtube_shorts: {
    name: "YouTube Shorts (Demand Gen)", paid: true, source: "R9",
    method: "A Demand Gen campaign using short videos, including a creator's video with their permission.",
    why: "It suits things people want to watch being done before they decide.",
    signal: "Send sales or completed jobs with their value to Google Ads.",
  },
  ai_answers: {
    name: "AI answers and free listings", paid: false, source: "R7",
    method: "Keep prices, stock, photos and opening hours correct in Google Merchant Center or your Business Profile. Shopify and Etsy catalogues already reach ChatGPT in the US.",
    why: "It costs time, not ad spend, and reaches people asking for a recommendation.",
    signal: "Ask new customers how they found you and count the answers.",
  },
  own_customers: {
    name: "Your past customers", paid: false, source: "R8",
    method: "Message only those who agreed to hear from you, using Leadgen's campaigns, and ask happy ones to recommend you.",
    why: "They already trust you, and there is no ad to pay for.",
    signal: "Count repeat orders and who recommended whom.",
  },
} satisfies Record<string, Channel>;
export type ChannelId = keyof typeof CHANNELS;

export type Angle = { id: string; hook: string; show: string };
export type SegmentRule = {
  id: string;
  name: string;
  situation: string;
  trigger: string;
  objections: string[];
  words: string[];
  channels: ChannelId[];
  angles: Angle[];
  creator: string;
};

const REPEAT: SegmentRule = {
  id: "repeat", name: "Bought from you before",
  situation: "They know you and may need you again.",
  trigger: "Something wears out, a season changes, or a friend asks who they use.",
  objections: ["Forgot your name", "Nothing new to come back for"],
  words: ["who did we use last time", "do you still have"],
  channels: ["own_customers"],
  angles: [{ id: "back", hook: "What's new since you last bought", show: "One useful change, and how to come back." }],
  creator: "A real past customer, with their permission.",
};

export const SEGMENTS: Record<Kind, SegmentRule[]> = {
  online_store: [
    {
      id: "replacing", name: "Fed up with what they have",
      situation: "The one they own has let them down and they want a better one.",
      trigger: "It broke, wore out or disappointed them again.",
      objections: ["Is it really better?", "Why does it cost more?", "Can I return it?"],
      words: ["best one that lasts", "worth the money", "stopped working after"],
      channels: ["meta_broad", "google_search"],
      angles: [
        { id: "proof", hook: "What usually goes wrong, and how this is made differently", show: "The weak point of an ordinary one beside yours, filmed close up." },
        { id: "test", hook: "We used it hard for a month", show: "An honest before and after, faults included." },
      ],
      creator: "Someone who reviews products in detail and also says what they dislike.",
    },
    {
      id: "follows", name: "Saw it on someone they follow",
      situation: "They were not shopping, but liked how someone used it.",
      trigger: "A post that shows it in ordinary life.",
      objections: ["Would it suit me?", "Is this only an advert?", "I don't know this brand"],
      words: ["where is that from", "need this", "link please"],
      channels: ["tiktok_creator", "meta_broad"],
      angles: [
        { id: "day", hook: "A normal day with it", show: "A creator using it in their own way, not reading a script." },
        { id: "maker", hook: "Why I started making this", show: "The owner, the workshop and one decision that cost more." },
      ],
      creator: "Small creators whose comments ask where things are from. Look at the comments before the follower count.",
    },
    {
      id: "occasion", name: "Buying for a date",
      situation: "A trip, event or new season is coming and they need it in time.",
      trigger: "The date gets close.",
      objections: ["Will it arrive in time?", "What if it isn't right?"],
      words: ["for a wedding", "for holiday", "next day delivery"],
      channels: ["meta_broad", "tiktok_search"],
      angles: [
        { id: "ready", hook: "Sorted before the day", show: "The full set for one occasion, with the last order date." },
        { id: "three", hook: "One thing, three ways to use it", show: "Three quick uses, so it is not bought for one day only." },
      ],
      creator: "Someone who plans trips or events on camera.",
    },
    {
      id: "comparing", name: "Comparing shops now",
      situation: "They know what they want and are choosing who to buy from.",
      trigger: "They search by product name or ask for a recommendation.",
      objections: ["Is this shop real?", "Delivery cost", "Returns"],
      words: ["reviews", "vs", "where to buy"],
      channels: ["google_search", "tiktok_search", "ai_answers"],
      angles: [
        { id: "facts", hook: "Price, delivery and returns, up front", show: "The facts buyers check last, shown first." },
        { id: "compare", hook: "Which one should you pick?", show: "A fair comparison, including who it is not for." },
      ],
      creator: "Someone who makes side-by-side comparisons.",
    },
    {
      id: "gift", name: "Buying for someone else",
      situation: "They need a present and don't know the details.",
      trigger: "A birthday or holiday.",
      objections: ["What if they don't like it?", "Which one do I choose?"],
      words: ["gift ideas for", "gift for someone who has everything"],
      channels: ["meta_broad", "google_search"],
      angles: [{ id: "easy", hook: "An easy present to get right", show: "How to choose, and how an exchange works." }],
      creator: "Someone who makes gift guides.",
    },
    REPEAT,
  ],
  local_service: [
    {
      id: "urgent", name: "It just broke",
      situation: "Something failed and they want it fixed today.",
      trigger: "A leak, a breakdown or no service.",
      objections: ["Can they come now?", "What will it cost?", "Can I trust them in my home?"],
      words: ["near me", "emergency", "open now", "same day"],
      channels: ["google_search", "google_local"],
      angles: [
        { id: "now", hook: "Call answered now, and a time you can plan around", show: "Your phone number, hours, area and call-out price." },
        { id: "price", hook: "The price before the work starts", show: "How you quote, with a real example." },
      ],
      creator: "Not needed: reviews and a quick answer matter more here.",
    },
    {
      id: "planned", name: "Planning a bigger job",
      situation: "They have time, and are collecting quotes.",
      trigger: "An old unit, a renovation or a rising bill.",
      objections: ["Is the quote fair?", "How much mess?", "Will they finish?"],
      words: ["cost to replace", "how long does it take", "quotes"],
      channels: ["meta_broad", "google_search", "youtube_shorts"],
      angles: [
        { id: "job", hook: "One job from start to finish", show: "Before, during and after a real local job, with the owner's permission." },
        { id: "cost", hook: "What changes the price", show: "Three things that make a quote go up or down." },
      ],
      creator: "A local home-improvement or renovation account.",
    },
    {
      id: "putting_off", name: "Living with a small fault",
      situation: "It still works, so they keep leaving it.",
      trigger: "It gets worse, or they see what it turns into.",
      objections: ["It's not that bad", "They'll sell me more than I need"],
      words: ["is it normal", "how to stop", "keeps happening"],
      channels: ["meta_broad", "youtube_shorts", "ai_answers"],
      angles: [
        { id: "signs", hook: "When to leave it, and when to call", show: "A tradesperson giving an honest answer, including when it can wait." },
        { id: "check", hook: "Check this yourself first", show: "A safe two-minute check." },
      ],
      creator: "Your own tradespeople on camera; a local home account second.",
    },
    {
      id: "moved", name: "Just moved in",
      situation: "New to the area, with no one to call yet.",
      trigger: "The first fault in a new home.",
      objections: ["Who is reliable here?"],
      words: ["recommend a local", "who do you use"],
      channels: ["google_local", "ai_answers"],
      angles: [{ id: "local", hook: "Your first call in a new home", show: "The streets you cover and recent local reviews." }],
      creator: "A local area or community account.",
    },
    REPEAT,
  ],
  local_place: [
    {
      id: "starting", name: "Starting something new nearby",
      situation: "They have decided to begin and want somewhere close.",
      trigger: "A new routine, a new job or a move.",
      objections: ["Is it far?", "Am I tied in?", "What does it cost?"],
      words: ["near me", "prices", "first visit"],
      channels: ["google_search", "meta_broad", "ai_answers"],
      angles: [
        { id: "first", hook: "What happens on your first visit", show: "Walk through the door, filmed from the customer's side." },
        { id: "price", hook: "What it costs, with no surprises", show: "The price list and how to stop." },
      ],
      creator: "A local creator who tries places in your town.",
    },
    {
      id: "nervous", name: "Interested but unsure",
      situation: "They want to go, but worry about feeling out of place.",
      trigger: "They see people like themselves there.",
      objections: ["Will I look silly?", "Will they push me to buy?"],
      words: ["is it for beginners", "what to expect", "going alone"],
      channels: ["meta_broad", "tiktok_creator"],
      angles: [
        { id: "meet", hook: "Meet who you'll meet", show: "Staff introducing themselves and answering one awkward question." },
        { id: "alone", hook: "I went on my own for the first time", show: "A real first visit, told honestly." },
      ],
      creator: "A local creator who is new to it, not an expert.",
    },
    {
      id: "switching", name: "Unhappy where they go now",
      situation: "They already pay someone else and are losing patience.",
      trigger: "A price rise, a long wait or a bad visit.",
      objections: ["Is switching a hassle?", "Will this be any better?"],
      words: ["alternative to", "how to cancel", "reviews"],
      channels: ["google_search", "meta_broad"],
      angles: [{ id: "switch", hook: "Switching takes one visit", show: "The steps, and what you do about the thing people complain of." }],
      creator: "A customer who switched, with permission.",
    },
    {
      id: "date", name: "Getting ready for a date",
      situation: "An event or trip gives them a deadline.",
      trigger: "The date gets close.",
      objections: ["Is there time?", "Can I get a slot?"],
      words: ["before a wedding", "appointments this week"],
      channels: ["meta_broad", "google_search"],
      angles: [{ id: "slots", hook: "How far ahead to book", show: "A simple timeline and the next open times." }],
      creator: "Someone local sharing their own preparations.",
    },
    REPEAT,
  ],
};

/** Extra doubts and wording when the product is worn: fit decides most of these sales. */
export const WORN = /\b(?:cloth(?:es|ing)|apparel|fashion|t-?shirts?|tees?|hoodies?|dress(?:es)?|jeans|trousers|jackets?|knitwear|shoes|trainers|sneakers|activewear|swimwear|streetwear)\b/i;
export const WORN_EXTRA = {
  objections: ["Will it fit me?"],
  words: ["true to size", "how does it fit", "heavyweight cotton"],
  show: "Show it on several body shapes, with each person's height and size on screen.",
};

/** Where to read customers' own words, by hand, before writing any advert. */
export const LISTENING = {
  source: "R5",
  steps: [
    "Read your last 30 reviews, messages and calls. Copy the exact words people used before they bought.",
    "Type your product into Google, TikTok and YouTube search and note the suggested endings.",
    "Read public threads where people ask for recommendations. Note the complaints. Don't post adverts or message anyone.",
    "Replace the example phrases in this plan with the ones you found.",
  ],
};
