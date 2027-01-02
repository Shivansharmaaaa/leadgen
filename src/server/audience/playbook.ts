/**
 * The rules an audience plan is built from. Every rule names the section of
 * docs/AUDIENCE_RESEARCH.md it rests on; change the doc and the version together.
 *
 * Segments describe a situation someone buys in, never a trait of a person.
 * They are guesses for the owner to test, and the page says so.
 */
export const PLAYBOOK_VERSION = "2027-01c";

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
  /** Google writes the advert and picks the searches, so there is nothing to vary: one test at most. */
  noCopy?: boolean;
  /** People watch or see it, so it needs a picture, a clip or a creator. */
  visual?: boolean;
  source: string;
};

export const CHANNELS = {
  google_search: {
    name: "Google Search", paid: true, source: "R2",
    method: "One Search campaign per test, on words people type when ready to buy, shown only to people in your area. Don't split a test into smaller campaigns.",
    why: "These people are already looking, so a small budget is not spent on creating the need.",
    signal: "Count calls, orders and bookings as the goal, not clicks. Add the value of each completed sale when you can.",
  },
  google_local: {
    name: "Google local lead ads", paid: true, noCopy: true, source: "R2",
    method: "Local Services Ads. Use Google's own eligibility check for your kind of business and area, have a verified Business Profile, and finish verification before you plan around it. In the US, Google is moving existing accounts into Performance Max by itself: save your old reports first.",
    why: "You pay for a call or message rather than a click, at the top of a local search.",
    signal: "Rate each lead in Google so bad ones can be credited, and count here which leads became customers.",
  },
  meta_broad: {
    name: "Instagram and Facebook", paid: true, visual: true, source: "R4",
    method: "An Advantage+ campaign with a broad audience. Each advert speaks to one buying situation; the platform finds who responds.",
    why: "The advert does the sorting, so different ideas matter more than detailed audience settings.",
    signal: "Choose purchases or bookings as the goal. If nothing sends Meta your sales yet, count them here; send customer details only for people who agreed.",
  },
  tiktok_creator: {
    name: "TikTok creators, then Spark Ads", paid: true, visual: true, source: "R3",
    method: "Send the product to a few small creators or pay for a post, disclosed as such. Boost only the posts that bring sales, as Spark Ads. TikTok asks for at least about $20 a day per ad group and $50 a day per campaign, so run a small test over fewer days.",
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
    name: "YouTube Shorts (Demand Gen)", paid: true, visual: true, source: "R9",
    method: "A Demand Gen campaign using short videos, including a creator's video with their permission.",
    why: "It suits things people want to watch being done before they decide.",
    signal: "Send completed sales with their value to Google Ads.",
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

export type Angle = { id: string; hook: string; show: string; /** Has to be watched, so it is no use as a text advert. */ film?: boolean };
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

const SWITCHING: SegmentRule = {
  id: "switching", name: "Unhappy where they go now",
  situation: "They already pay someone else and are losing patience.",
  trigger: "A price rise, a long wait or a bad visit.",
  objections: ["Is switching a hassle?", "Will this be any better?"],
  words: ["alternative to", "how to cancel", "reviews"],
  channels: ["google_search", "meta_broad"],
  angles: [{ id: "switch", hook: "How switching works, step by step", show: "The steps, and what you do about the thing people complain of." }],
  creator: "A customer who switched, with permission.",
};

const DATE: SegmentRule = {
  id: "date", name: "Getting ready for a date",
  situation: "An event or trip gives them a deadline.",
  trigger: "The date gets close.",
  objections: ["Is there time?", "Can I get a slot?"],
  words: ["before a wedding", "appointments this week"],
  channels: ["meta_broad", "google_search"],
  angles: [{ id: "slots", hook: "How far ahead to book", show: "A simple timeline and the next open times." }],
  creator: "Someone local sharing their own preparations.",
};

/** For work that isn't a repair. Nothing has broken: they are choosing, due again, or up against a date. */
const SERVICE: SegmentRule[] = [
  {
    id: "deciding", name: "Comparing before they decide",
    situation: "They are weighing it up, and want a figure and a feel for you first.",
    trigger: "A change at home or work makes them look into it.",
    objections: ["What will it cost in all?", "What is included?", "How do I know you're good?"],
    words: ["prices", "how much does it cost", "quotes"],
    channels: ["google_search", "meta_broad", "ai_answers"],
    angles: [
      { id: "price", hook: "The price, and what changes it", show: "Your price list, with one real example from start to finish." },
      { id: "included", hook: "What you get, and what you don't", show: "The full list, including the parts people assume and shouldn't." },
    ],
    creator: "A local creator who shows what things really cost.",
  },
  {
    id: "regular", name: "Needs it done regularly",
    situation: "It comes round every few weeks, months or years, and it's time again.",
    trigger: "A reminder, a due date, or it starts to show.",
    objections: ["Will it be the same person?", "Can I get a time that suits me?", "Is it worth it this often?"],
    words: ["near me", "weekly", "prices"],
    channels: ["google_search", "meta_broad", "ai_answers"],
    angles: [
      { id: "often", hook: "How often it really needs doing", show: "An honest guide, including when it can wait, and how to book the next one." },
      { id: "visit", film: true, hook: "One visit from start to finish", show: "A real visit, with the customer's permission." },
    ],
    creator: "A customer who comes back often, with their permission.",
  },
  DATE,
  {
    id: "first_time", name: "Doing it for the first time",
    situation: "They have never needed this before, or are new to the area, and don't know who to trust.",
    trigger: "Something new: a pet, a home, a car, a child's exam or a big event.",
    objections: ["What happens?", "What should I ask?", "Will I be judged for not knowing?"],
    words: ["how to choose", "what to expect", "recommended"],
    channels: ["google_search", "meta_broad", "ai_answers"],
    angles: [
      { id: "first", hook: "What happens the first time", show: "Each step, what to bring or prepare, and what it costs." },
      { id: "ask", hook: "What to ask anyone before you book", show: "Fair questions, and your own answers to them." },
    ],
    creator: "Someone local who is new to it, not an expert.",
  },
  SWITCHING,
  REPEAT,
];
/** Cars: a fault that worries people, but not a home emergency. */
const WARNING: SegmentRule = {
  id: "warning", name: "Something sounds or feels wrong",
  situation: "A noise, a smell or a warning light, and they don't know how serious it is.",
  trigger: "It gets louder, or the light comes back on.",
  objections: ["Will they find things that aren't wrong?", "What will it cost just to look?"],
  words: ["warning light", "strange noise", "what does it mean"],
  channels: ["google_search", "ai_answers"],
  angles: [{ id: "check", hook: "What it can mean, and how we check", show: "The check, its price, and who decides what happens next. Never say a vehicle is safe to drive." }],
  creator: "Your own mechanic on camera, explaining one check.",
};

/** For a local service these are about repairs and home improvements. Other services use SERVICE, by way of segmentsFor. */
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
        { id: "test", film: true, hook: "We used it hard for a month", show: "An honest before and after, faults included." },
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
        { id: "day", film: true, hook: "A normal day with it", show: "A creator using it in their own way, not reading a script." },
        { id: "maker", film: true, hook: "Why I started making this", show: "The owner, the workshop and one decision that cost more." },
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
      channels: ["google_search", "meta_broad", "youtube_shorts"],
      angles: [
        { id: "job", film: true, hook: "One job from start to finish", show: "Before, during and after a real local job, with the owner's permission." },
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
        { id: "signs", hook: "When to leave it, and when to call", show: "The person who does the work giving an honest answer, including when it can wait." },
        { id: "check", hook: "Check this yourself first", show: "A safe two-minute check." },
      ],
      creator: "Your own people on camera; a local home account second.",
    },
    {
      id: "moved", name: "Just moved in",
      situation: "New to the area, with no one to call yet.",
      trigger: "The first fault in a new home.",
      objections: ["Who is reliable here?"],
      words: ["recommend a local", "who do you use"],
      channels: ["google_search", "ai_answers"],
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
    SWITCHING,
    DATE,
    REPEAT,
  ],
};

/** Extra doubts and wording when the product is worn: fit decides most of these sales. */
export const WORN = /\b(?:cloth(?:es|ing)|apparel|fashion|t-?shirts?|tees?|hoodies?|dress(?:es)?|jeans|trousers|jackets?|knitwear|shoes|trainers|sneakers|activewear|swimwear|streetwear)\b/i;
export const WORN_EXTRA = {
  objections: ["Will it fit me?"],
  words: ["true to size", "how does it fit"],
  show: "Show it on several body shapes, with each person's height and size on screen.",
};

/**
 * What we know about a field: the words people type, by situation, and where
 * its customers can be met. Generic phrases such as "near me" buy clicks from
 * every business at once, so a plan for a known field uses these instead. They
 * are our own starting points, not research: the owner's own calls are better.
 */
export type Trade = {
  id: string; name: string; re: RegExp; words: Partial<Record<string, string[]>>; exclude: string[];
  /** The situations that suit it, most likely first. Left out for home repairs, which use SEGMENTS.local_service. */
  segments?: string[];
  /** Free places and people to meet customers through. */
  places: string[];
};
const PAST = "Past customers who agreed to hear from you: ask who else they know.";
export const TRADES: Trade[] = [
  {
    id: "car_repair", name: "car repair", segments: ["regular", "warning", "switching", "first_time", "repeat"],
    re: /\b(?:garages?(?! (?:doors?|conversions?|floors?|roofs?))|(?:car|auto|vehicle|mobile) mechanics?|mots?|(?:car|auto|vehicle|van|brakes?|clutch|exhaust|engine) (?:repairs?|servic\w+|maintenance|diagnos\w+|body ?shops?)|(?:tyres?|tires?|body ?shops?|car (?:detail\w*|valet\w*)))\b/i,
    words: {
      regular: ["mot near me", "car service cost", "oil change near me"], warning: ["brakes grinding", "engine warning light on", "car noise when braking"],
      switching: ["independent garage reviews", "alternative to main dealer service"], first_time: ["trusted mechanic near me", "local garage reviews"],
    },
    exclude: ["parts", "used cars", "garage doors", "manual"],
    places: ["Local firms that run vans: ask who looks after them.", "Tyre shops, bodyshops and test stations that don't do what you do: send each other work.",
      "Driving instructors and taxi firms, whose cars need regular work.", "Past customers who agreed to hear from you, before their next test or service."],
  },
  {
    id: "lettings", name: "lettings and property", segments: ["deciding", "switching", "first_time", "repeat"],
    re: /\b(?:lettings?(?: agen\w+)?|estate agen\w+|realtors?|real estate|property manage\w+)\b/i,
    words: {
      deciding: ["rental valuation", "letting agent fees", "what is my house worth"], switching: ["change letting agent", "letting agent reviews"],
      first_time: ["first time landlord help", "how to rent out my house"],
    },
    exclude: ["rooms to rent", "flats to rent", "council", "template"],
    places: ["Mortgage brokers, solicitors and accountants, who hear first that someone is buying, selling or letting.", "Builders and decorators working on homes about to be let or sold.",
      "Landlord associations and their local meetings.", PAST],
  },
  {
    id: "pet_walking", name: "dog walking and pet care", segments: ["regular", "first_time", "date", "switching", "repeat"],
    re: /\b(?:(?:dog|pet|cat|puppy)[- ](?:walk\w*|sit\w*|train\w*|visits?|day ?care)|puppy classes)\b/i,
    words: {
      regular: ["dog walker near me", "daily dog walking prices"], first_time: ["puppy visits while at work", "puppy training classes near me"],
      date: ["pet sitter for holidays", "dog sitter for a weekend"], switching: ["dog walker reviews", "reliable dog walker"],
    },
    exclude: ["dog leads", "harness", "dog breeds"],
    places: ["Vets and groomers near you: ask if you may leave a card.", "The parks and fields where you already walk, when people stop to ask.",
      "Offices and apartment buildings that allow dogs.", PAST],
  },
  {
    id: "salon", name: "hair and beauty", segments: ["regular", "date", "switching", "first_time", "repeat"],
    re: /\b(?:salons?|hair(?:dress\w*|cuts?|styl\w*)?|barbers?(?:hops?)?|nail (?:bars?|salons?|techs?|technicians?)|manicures?|beaut(?:y|icians?)|blow[- ]?dr\w+|balayage|lash(?:es)?|eyebrows?|men'?s grooming)\b/i,
    words: {
      regular: ["hairdresser near me", "barber near me", "root colour prices"], date: ["wedding hair and makeup", "hair appointment this week"],
      switching: ["hair salon reviews", "hair colour correction"], first_time: ["recommended hairdresser near me", "first balayage what to expect"],
    },
    exclude: ["products", "wigs", "tutorial", "at home"],
    places: ["Wedding shops, photographers and venues: their customers need you on a date.", "Gyms, dance studios and cafes on your street: swap cards.",
      "Letting agents who welcome new residents to the area.", "Clients who agree to you sharing their before and after photo."],
  },
  {
    id: "pet_grooming", name: "pet grooming and boarding", segments: ["regular", "first_time", "date", "switching", "repeat"],
    re: /\b(?:(?:dog|pet|cat|puppy) (?:boarding|spas?|baths?)|groom(?:ers?|ing)|kennels?|catter(?:y|ies))\b/i,
    words: {
      regular: ["dog groomer near me", "dog grooming prices", "cockapoo groomer"], first_time: ["puppy first groom", "groomer for nervous dogs"],
      date: ["dog boarding for holidays", "dog groomer available this week"], switching: ["dog groomer reviews", "gentle dog groomer"],
    },
    exclude: ["clippers", "grooming kit", "shampoo"],
    places: ["Vets near you: ask the front desk who they suggest, and if you may leave a card.", "Dog walkers, trainers, day cares and breeders, who are asked for a groomer all the time.",
      "Puppy classes: offer to show owners how to prepare for a first groom.", PAST],
  },
  {
    id: "removals", name: "removals", segments: ["date", "deciding", "first_time", "repeat"],
    re: /^removals?\b|\b(?:(?:house|home|office|furniture|piano|domestic) (?:removals?|moves?|moving)|removals? (?:firms?|compan\w+|services?)|movers?|moving (?:compan\w+|services?)|man (?:and|with) a? ?van)\b/i,
    words: {
      date: ["movers available this week", "removals short notice"], deciding: ["house removal quotes", "moving company cost"],
      first_time: ["how to choose a removal company", "do movers pack for you"],
    },
    exclude: ["van hire", "boxes", "junk"],
    places: ["Estate agents and letting agents, who know who is about to move.", "Solicitors who handle house sales.", "Self storage sites: their customers are often between homes.", PAST],
  },
  {
    id: "events", name: "weddings and events", segments: ["date", "deciding", "first_time", "repeat"],
    re: /\b(?:weddings?|photograph\w*|videograph\w*|cater(?:ers?|ing)|venues?|(?:event|party) (?:planner\w*|hire|planning)|florists?|djs?)\b/i,
    words: {
      date: ["wedding photographer near me", "party caterer near me", "venue hire near me"], deciding: ["wedding photographer prices", "catering cost per person", "venue hire cost"],
      first_time: ["questions to ask a wedding photographer", "how to choose a venue"],
    },
    exclude: ["stock photos", "camera", "recipes", "invitations"],
    places: ["The suppliers people book before you, such as venues and planners: ask to be on their list.", "Wedding and event fairs near you.",
      "Companies, clubs and halls that hold events every year.", "Past clients who agree to you sharing their photos and naming you."],
  },
  {
    id: "lessons", name: "lessons", segments: ["date", "first_time", "switching", "repeat"],
    re: /\b(?:tutor(?:s|ing)?|tuition|(?:driving|music|piano|guitar|singing|swimming|language|dance|art|maths?) (?:lessons?|schools?|teach\w*|instructors?|class(?:es)?))\b/i,
    words: {
      date: ["exam revision tutor", "intensive driving course"], first_time: ["beginner piano lessons", "first driving lesson price"],
      switching: ["tutor reviews", "change driving instructor"],
    },
    exclude: ["worksheets", "youtube", "theory test app"],
    places: ["Schools, libraries and community centres: ask to put up a notice for parents.", "Music shops, sports clubs and theatre groups.",
      "Parents who agree to recommend you. Speak to parents, never to their children.", "Local parents' groups, within their rules."],
  },
  {
    id: "storage", name: "self storage", segments: ["date", "deciding", "first_time", "repeat"],
    re: /\b(?:self[- ]?storage|storage (?:units?|lockers?|facilit\w+))\b/i,
    words: {
      date: ["storage while moving house", "student summer storage"], deciding: ["storage unit prices", "10x10 storage unit cost"],
      first_time: ["what size storage unit do i need", "how does self storage work"],
    },
    exclude: ["boxes", "cloud", "furniture"],
    places: ["Removals firms, estate agents and letting agents.", "Small online sellers and market traders with stock at home.", "Colleges, before the end of term.", PAST],
  },
  {
    id: "cleaning_gardens", name: "cleaning and gardens", segments: ["regular", "deciding", "date", "switching", "repeat"],
    re: /(?<!\b(?:drain|duct|sewer|gutter|chimney|vent|boiler)s? )\b(?:clean(?:ers?|ing)|maids?|gardeners?|gardening|landscap\w+|lawns?)\b/i,
    words: {
      regular: ["weekly cleaner near me", "regular gardener prices"], deciding: ["deep clean cost", "garden landscaping quotes"],
      date: ["end of tenancy cleaning", "move out cleaning"], switching: ["cleaner reviews", "reliable house cleaner"],
    },
    exclude: ["products", "machine", "how to clean"],
    places: ["Letting agents and landlords, who need homes cleaned or tidied between tenants.", "Small offices, clinics and shops near jobs you already do.",
      "Your customers' neighbours: ask the customer first, then leave a card.", PAST],
  },
  {
    id: "plumbing", name: "plumbing", re: /\b(?:plumb\w*|drains?|sewers?|toilets?|water heaters?|burst pipes?|septic)\b/i,
    words: {
      urgent: ["emergency plumber near me", "burst pipe repair", "blocked toilet plumber", "no hot water plumber", "24 hour plumber"],
      planned: ["water heater replacement cost", "bathroom plumbing quote", "repipe house cost"],
      putting_off: ["dripping tap repair", "slow drain keeps coming back", "low water pressure in house"],
      moved: ["local plumber reviews", "recommended plumber near me"],
    },
    exclude: ["plumbing supplies", "pipe fittings", "how to unblock"],
    places: ["Kitchen and bathroom fitters, builders and letting agents, who need someone they can call.", "Trade counters, where other trades are asked who they would use.", "Residents' groups where neighbours ask for a name, within their rules.", PAST],
  },
  {
    id: "heating_cooling", name: "heating and cooling", re: /\b(?:hvac|heating|furnaces?|boilers?|heat pumps?|air con\w*|ac|a\/c|cooling|mini[- ]?splits?|radiators?)\b/i,
    words: {
      urgent: ["no heat emergency", "furnace not working", "boiler repair today", "ac repair same day"],
      planned: ["furnace replacement cost", "heat pump installation quote", "new boiler quote", "repair or replace old furnace"],
      putting_off: ["furnace making noise", "boiler losing pressure", "ac not cooling well"],
      moved: ["local heating company reviews", "furnace check near me"],
    },
    exclude: ["parts", "filters", "manual", "portable"],
    places: ["Landlords and letting agents with systems to look after, and builders who need someone they can call.", "Trade counters, where other trades are asked who they would use.", "Residents' groups where neighbours ask for a name, within their rules.", PAST],
  },
  {
    id: "electrical", name: "electrical", re: /\b(?:electric(?:al|ians?)|rewir\w*|fuse ?box\w*|ev chargers?|lighting installation)\b/i,
    words: {
      urgent: ["emergency electrician near me", "power out in part of house", "breaker keeps tripping", "burning smell from outlet"],
      planned: ["electrical panel upgrade cost", "ev charger installation quote", "rewire house cost"],
      putting_off: ["lights flickering in house", "outlet not working"],
      moved: ["local electrician reviews", "electrical check for new home"],
    },
    exclude: ["electrical supplies", "wiring diagram"],
    places: ["Builders, kitchen fitters, letting agents and car dealers that sell electric cars.", "Trade counters, where other trades are asked who they would use.", "Residents' groups where neighbours ask for a name, within their rules.", PAST],
  },
];
/** Where to meet customers of a field we don't know. An online shop has none of these. */
export const PLACES: Record<Kind, string[]> = {
  online_store: [],
  local_service: ["Businesses that meet the same people just before they need you: ask who they suggest, and suggest them in return.", "Places your customers already go: ask before you leave a card.",
    "Residents' groups where neighbours ask for a name, within their rules.", PAST],
  local_place: ["Shops and services on your street with the same customers: swap cards.", "Employers, clubs and schools nearby: offer a first visit, not a discount you can't keep up.",
    "Letting agents who welcome new residents to the area.", PAST],
};
/** Searches that cost money and rarely buy, for any local business. A plan drops any it sells, such as a course. */
export const EXCLUDE_LOCAL = ["jobs", "salary", "course", "training", "apprenticeship", "DIY", "free"];

/** Which situation a local firm's work mostly is, read from how the owner describes it or what a job was called. */
export const URGENT = /\b(?:emergenc\w*|burst\w*|leak\w*|blocked|clogged|flood\w*|no (?:heat|hot water|power)|broken|breakdowns?|broke down|24[ /-]?(?:7|hours?)|same[- ]day|call[- ]?outs?)\b/i;
export const PLANNED = /\b(?:replac\w*|install\w*|new (?:boiler|furnace|system|unit|roof|kitchen|bathroom)|upgrad\w*|renovat\w*|remodel\w*|refurb\w*|rewir\w*|conversions?|quotes?|estimates?)\b/i;

/** Work that mends or improves something, in a field without its own list above. Only this gets "It just broke". */
const MENDS = /\b(?:repairs?|repairing|fix(?:es|ing)?|locksmiths?|roof\w*|glazi\w*|handym[ae]n|pest|appliances?|builders?|building work|carpent\w*|joiner\w*|plaster\w*|decorat\w*|towing|recovery|restoration)\b/i;
export const isRepair = (sells: string, whoBuys: string) => [URGENT, PLANNED, MENDS].some((re) => re.test(sells)) || URGENT.test(whoBuys);

/** Read without the "for …" first: cleaning for letting agents is cleaning. */
export function tradeOf(kind: Kind, sells: string): Trade | null {
  const find = (text: string) => TRADES.find((t) => (t.segments ? kind !== "online_store" : kind === "local_service") && t.re.test(text));
  return find(sells.replace(/\bfor\b.*/i, "")) ?? find(sells) ?? null;
}

/** The situations that fit what this business does. */
export function segmentsFor(kind: Kind, trade: Trade | null, repair: boolean): SegmentRule[] {
  if (trade?.segments) return trade.segments.map((id) => [...SERVICE, WARNING].find((s) => s.id === id)!);
  return kind === "local_service" && !repair ? SERVICE : SEGMENTS[kind];
}

/** For everything but repairs: words in the owner's own description of their buyers that point at a buying situation. */
export const CUES: Record<string, RegExp> = {
  occasion: /\b(?:trips?|holidays?|vacations?|weddings?|part(?:y|ies)|events?|festivals?|season|summer|winter)\b/i,
  date: /\b(?:trips?|holidays?|vacations?|weddings?|part(?:y|ies)|events?|prom|moving|move|exams?|tests?)\b/i,
  gift: /\b(?:gifts?|presents?|birthdays?|christmas|for (?:a friend|someone|their (?:wife|husband|partner|mum|mom|dad)))\b/i,
  replacing: /\b(?:replac\w*|worn out|wore out|broke|fell apart|lost (?:its|their) shape|fed up|tired of)\b/i,
  follows: /\b(?:influencers?|creators?|instagram|tiktok|saw (?:it|us|them) on)\b/i,
  starting: /\b(?:beginners?|starting|new to|first time|moved)\b/i,
  nervous: /\b(?:nervous|unsure|shy|intimidat\w*)\b/i,
  deciding: /\b(?:compar\w*|quotes?|prices?|shop(?:ping)? around)\b/i,
  regular: /\b(?:regular\w*|weekly|monthly|yearly|every (?:week|month|year|few weeks)|at work|due)\b/i,
  first_time: /\b(?:first[- ]time\w*|new (?:pupp(?:y|ies)|landlords?|drivers?|to|in)|just (?:got|bought|moved)|beginners?)\b/i,
  warning: /\b(?:nois\w*|warning lights?|grinding|breakdowns?|broke down)\b/i,
  switching: /\b(?:switch\w*|unhappy|leaving|let down)\b/i,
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
