import { eq } from "drizzle-orm";
import { db, tenants, locations, staff, knowledgeFacts, type TenantSettings } from "@/server/db";
import { NORTHSIDE_VOICE } from "./northside-voice";

/**
 * Demo businesses beyond HVAC, so the agent is tried on more than one trade.
 * Fictional: example.com-style addresses, staff with no phone numbers (alerts
 * cannot text anyone). Re-runnable: each tenant is replaced, and northside-hvac
 * only gains the per-tenant voice settings that used to be hardcoded.
 *
 * The garage, lettings, grooming and salon businesses follow the starter packs
 * in docs/FIELDS.md. Their phone numbers are from the ranges kept for fiction.
 *
 *   npx tsx --env-file=.env scripts/seed-verticals.ts                  all of them
 *   npx tsx --env-file=.env scripts/seed-verticals.ts willow-salon     only the ones named
 */

type Hours = { day: number; open: string; close: string }[];
type Vertical = {
  slug: string; name: string; country: string; timezone: string; vertical: string;
  settings: TenantSettings;
  location: { name: string; addressLine1: string; city: string; region: string; postalCode: string; phone: string; hours: Hours; serviceArea: string[] };
  owner: { name: string; email: string };
  facts: { category: string; key: string; value: string }[];
};

const weekdays = (open: string, close: string, sat?: [string, string]): Hours => [
  ...[1, 2, 3, 4, 5].map((day) => ({ day, open, close })),
  ...(sat ? [{ day: 6, open: sat[0], close: sat[1] }] : []),
];

const VERTICALS: Vertical[] = [
  {
    slug: "maple-immigration",
    name: "Maple Immigration Services",
    country: "CA",
    timezone: "America/Toronto",
    vertical: "professional_services",
    settings: {
      businessName: "Maple Immigration Services",
      agentName: "Maya",
      tone: "warm",
      priceFloor: 0,
      priceCeiling: 6000,
      currency: "CAD",
      autoSendThreshold: 0.75,
      // Someone facing removal needs a person now; a refusal or a lawyer
      // question is a consultant's call, not the assistant's.
      escalationTriggers: ["removal order", "deportation", "detained", "border hold", "refused entry"],
      asrContext: "this is an immigration consultancy: 'PR' is permanent residency, 'IRCC' is the immigration " +
        "department, and 'Express Entry', 'CRS score', 'PGWP', 'LMIA' and 'study permit' are program names " +
        "('express century' is 'Express Entry', 'PG WP' is 'PGWP')",
      bookingNoun: "consultation with a licensed consultant",
      outboundReasons: {
        express_entry: "applying for permanent residency through Express Entry",
        study_permit: "a study permit for Canada",
        work_permit: "a Canadian work permit",
        sponsorship: "sponsoring a family member to come to Canada",
      },
      domainTerms: [
        "visa", "permit", "study permit", "work permit", "express entry", "pr", "permanent residency",
        "citizenship", "sponsorship", "sponsor", "ircc", "crs", "pgwp", "lmia", "immigration", "refusal",
      ],
    },
    location: {
      name: "Maple Immigration — Toronto", addressLine1: "200 Bay St, Suite 1400", city: "Toronto",
      region: "ON", postalCode: "M5J 2J2", phone: "+14165550190",
      hours: weekdays("09:00", "18:00", ["10:00", "14:00"]),
      serviceArea: ["Toronto", "Mississauga", "Brampton", "Markham", "online across Canada"],
    },
    owner: { name: "Priya Raman", email: "owner@mapleimmigration.example" },
    facts: [
      { category: "services", key: "Offered", value: "Express Entry permanent residency, study permits, post-graduation work permits (PGWP), LMIA-based and open work permits, spousal and family sponsorship, visitor visas, citizenship applications" },
      { category: "services", key: "Not offered", value: "criminal defence, appeals before the Federal Court, and immigration to countries other than Canada" },
      { category: "pricing", key: "Consultation", value: "$150 for a 45-minute consultation with a licensed consultant, credited in full if you go on to retain us" },
      { category: "pricing", key: "Express Entry application", value: "from $2,500 professional fee, government fees extra" },
      { category: "pricing", key: "Study permit application", value: "from $1,200 professional fee, government fees extra" },
      { category: "pricing", key: "Spousal sponsorship", value: "from $3,500 professional fee, government fees extra" },
      { category: "policy", key: "Who advises", value: "Every case is handled by a Regulated Canadian Immigration Consultant (RCIC) licensed by the College of Immigration and Citizenship Consultants. The assistant gives general information only." },
      { category: "policy", key: "Outcomes", value: "No one can guarantee an approval; decisions are made by IRCC. We assess your chances honestly in the consultation." },
      { category: "policy", key: "Payment", value: "Card or e-transfer. Professional fees can be paid in up to three instalments." },
      { category: "policy", key: "Languages", value: "Consultations in English, Hindi, Punjabi, Tamil and French" },
      { category: "products", key: "How it works", value: "a consultation first, where a licensed consultant reviews your situation and tells you which programs fit; then a written quote; we only start once you retain us" },
    ],
  },
  {
    slug: "brightpath-admissions",
    name: "BrightPath Admissions",
    country: "GB",
    timezone: "Europe/London",
    vertical: "education",
    settings: {
      businessName: "BrightPath Admissions",
      agentName: "Sam",
      tone: "warm",
      priceFloor: 0,
      priceCeiling: 3000,
      currency: "GBP",
      autoSendThreshold: 0.75,
      escalationTriggers: ["safeguarding", "visa refused"],
      asrContext: "this is a university admissions counselling service: 'UCAS' is the UK application system, " +
        "'Oxbridge' means Oxford and Cambridge, 'personal statement' and 'predicted grades' are application terms " +
        "('you cast' is 'UCAS', 'ox bridge' is 'Oxbridge')",
      bookingNoun: "free 30-minute counselling session",
      outboundReasons: {
        undergrad: "applying to UK universities for undergraduate study",
        postgrad: "a master's application",
        personal_statement: "help with your personal statement",
        interview: "interview coaching for Oxbridge or medicine",
      },
      domainTerms: [
        "university", "uni", "ucas", "oxbridge", "oxford", "cambridge", "personal statement", "application",
        "admission", "admissions", "course", "degree", "masters", "master's", "undergraduate", "interview",
        "scholarship", "offer", "predicted grades",
      ],
    },
    location: {
      name: "BrightPath — London", addressLine1: "18 Bedford Row", city: "London",
      region: "Greater London", postalCode: "WC1R 4EJ", phone: "+442075550144",
      hours: weekdays("09:00", "19:00", ["10:00", "16:00"]),
      serviceArea: ["London", "online across the UK and internationally"],
    },
    owner: { name: "James Okafor", email: "owner@brightpath.example" },
    facts: [
      { category: "services", key: "Offered", value: "university shortlisting, UCAS undergraduate applications, master's applications, personal statement coaching, Oxbridge and medicine interview coaching, scholarship search" },
      { category: "services", key: "Not offered", value: "writing personal statements for students, visa applications, and tutoring for A-level exams" },
      { category: "pricing", key: "Counselling session", value: "the first 30-minute counselling session is free" },
      { category: "pricing", key: "Undergraduate application package", value: "£1,450: shortlist of five universities, personal statement coaching, application review and one mock interview" },
      { category: "pricing", key: "Master's application package", value: "£1,250 for up to four programmes, including statement and CV review" },
      { category: "pricing", key: "Personal statement review", value: "£180 for two rounds of written feedback" },
      { category: "pricing", key: "Interview coaching", value: "£95 per hour, or £340 for a block of four" },
      { category: "policy", key: "Outcomes", value: "We never guarantee an offer: universities decide. We help students make the strongest application they can." },
      { category: "policy", key: "Integrity", value: "Students write their own personal statements; we coach, we never write them." },
      { category: "policy", key: "Payment", value: "Card or bank transfer; packages can be split into three monthly payments" },
      { category: "products", key: "How it works", value: "a free 30-minute counselling session first to understand goals and grades, then a recommended package with a written price; nothing is charged until the student chooses one" },
    ],
  },
  {
    slug: "kingfisher-garage",
    name: "Kingfisher Garage",
    country: "GB",
    timezone: "Europe/London",
    vertical: "automotive",
    settings: {
      bookingsAtOnce: 3, serviceMinutes: { "MOT": 60, "Interim service": 90, "Full service": 180, "Brake pads": 120 },
      businessName: "Kingfisher Garage",
      agentName: "Ellie",
      tone: "warm",
      priceFloor: 0,
      priceCeiling: 2500,
      currency: "GBP",
      autoSendThreshold: 0.75,
      // A car that may not stop or steer, or a driver stuck in traffic, needs a person now.
      escalationTriggers: ["brakes failed", "brakes have failed", "no brakes", "steering failed", "hard shoulder", "live lane", "didn't authorise", "overcharged"],
      asrContext: "this is a car repair garage: 'MOT' is the yearly roadworthiness test, and 'DPF', 'EGR', 'ABS', " +
        "'cambelt', 'CV joint' and 'catalytic converter' are car parts ('M O tea' and 'emmo tea' are 'MOT', " +
        "'cam built' is 'cambelt', 'dee pee eff' is 'DPF')",
      bookingNoun: "booking at the garage",
      outboundReasons: {
        mot: "booking your MOT",
        service: "a service for your car",
        repair: "a repair on your car",
      },
      domainTerms: [
        "car", "van", "mot", "service", "brakes", "brake", "clutch", "cambelt", "tyre", "tyres", "exhaust", "engine",
        "gearbox", "battery", "warning light", "engine light", "diagnostic", "dpf", "garage", "courtesy car",
      ],
    },
    location: {
      name: "Kingfisher Garage, Leeds", addressLine1: "Unit 4, Example Yard", city: "Leeds",
      region: "West Yorkshire", postalCode: "LS1 1AA", phone: "+441134960142",
      hours: weekdays("08:00", "17:30", ["08:30", "12:30"]),
      serviceArea: ["Leeds", "Bradford", "Wakefield"],
    },
    owner: { name: "Nadeem Aslam", email: "owner@kingfishergarage.example" },
    facts: [
      { category: "services", key: "Offered", value: "MOT, interim service, full service, diagnostic check, brake repair, clutch replacement, cambelt replacement, tyres, exhaust repair, air conditioning regas" },
      { category: "services", key: "Not offered", value: "bodywork and paint, breakdown recovery, car sales, and work on fully electric cars" },
      { category: "pricing", key: "MOT", value: "£45" },
      { category: "pricing", key: "Interim service", value: "£129 for most cars, parts and oil included" },
      { category: "pricing", key: "Full service", value: "£229 for most cars, parts and oil included" },
      { category: "pricing", key: "Diagnostic check", value: "£60, taken off the bill if we do the repair" },
      { category: "pricing", key: "Brake pads", value: "from £140 per axle, fitted" },
      { category: "policy", key: "Repair quotes", value: "We give a firm price once we have seen the car, and we never do extra work without your approval." },
      { category: "policy", key: "Safe to drive", value: "Nobody here can say over the phone whether a car is safe to drive. If you are worried, don't drive it; your breakdown provider can bring it to us." },
      { category: "policy", key: "How long it takes", value: "an MOT takes about an hour, an interim service an hour and a half, a full service two to three hours" },
      { category: "policy", key: "Guarantee", value: "repairs are guaranteed for 12 months or 12,000 miles, parts and labour" },
      { category: "policy", key: "Courtesy car", value: "two courtesy cars, free for jobs that take more than a day, for drivers over 25; they need booking ahead" },
      { category: "products", key: "Makes", value: "most makes of petrol, diesel and hybrid car, and vans up to 3.5 tonnes" },
      { category: "products", key: "How it works", value: "book a time and leave the car with us; we call with what we found and the price, and start once you say yes" },
    ],
  },
  {
    slug: "rowan-pike-lettings",
    name: "Rowan & Pike Lettings",
    country: "GB",
    timezone: "Europe/London",
    vertical: "property",
    settings: {
      businessName: "Rowan & Pike Lettings",
      agentName: "Nina",
      tone: "professional",
      priceFloor: 0,
      priceCeiling: 2500,
      currency: "GBP",
      autoSendThreshold: 0.75,
      // Losing a home, arrears and discrimination are for the team, never the assistant.
      escalationTriggers: ["eviction", "evicted", "evicting", "section 8", "rent arrears", "behind on my rent", "flooding", "discriminated"],
      asrContext: "this is a lettings agency that rents out homes: 'EPC', 'HMO', 'holding deposit', 'guarantor', " +
        "'inventory' and 'Section 8' are renting terms ('e p see' is 'EPC', 'guaranteer' is 'guarantor')",
      bookingNoun: "viewing",
      outboundReasons: {
        viewing: "viewing a home to rent",
        landlord: "letting out your property",
      },
      domainTerms: [
        "flat", "house", "apartment", "bedroom", "two-bed", "one-bed", "rent", "let", "letting", "viewing", "tenant",
        "tenancy", "landlord", "deposit", "guarantor", "pets", "repair", "property", "available",
      ],
    },
    location: {
      name: "Rowan & Pike Lettings, Manchester", addressLine1: "12 Example Street", city: "Manchester",
      region: "Greater Manchester", postalCode: "M1 1AA", phone: "+441614960173",
      hours: weekdays("09:00", "18:00", ["10:00", "15:00"]),
      serviceArea: ["Manchester", "Salford", "Stockport"],
    },
    owner: { name: "Helen Rowan", email: "owner@rowanpike.example" },
    facts: [
      { category: "services", key: "Offered", value: "homes to rent, property viewing, tenant find, full management, rent valuation, repairs for tenants in homes we manage" },
      { category: "services", key: "Not offered", value: "selling homes, mortgage advice, and holiday lets" },
      { category: "products", key: "Two-bedroom flat, Mill Road", value: "£1,150 a month, available now, second floor, no parking" },
      { category: "products", key: "One-bedroom flat, Canal Street", value: "£895 a month, available now, lift in the building" },
      { category: "products", key: "Three-bedroom house, Ashfield Avenue", value: "£1,450 a month, available from March, small garden" },
      { category: "pricing", key: "Full management", value: "12% of the monthly rent, VAT included" },
      { category: "pricing", key: "Tenant find", value: "£495, VAT included" },
      { category: "pricing", key: "Rent valuation", value: "free" },
      { category: "pricing", key: "Tenancy deposit", value: "five weeks' rent, held in a government-approved scheme" },
      { category: "pricing", key: "Holding deposit", value: "one week's rent, taken off the first month's rent" },
      { category: "policy", key: "Applications", value: "The team checks every application against the same written criteria. The assistant can't accept, reject or rank anyone." },
      { category: "policy", key: "Rent offers", value: "We let homes at the advertised rent and don't take offers above it." },
      { category: "policy", key: "Pets", value: "You can ask to keep a pet with any home; the landlord considers each request." },
      { category: "policy", key: "About the area", value: "We describe the home, its transport and its shops. We don't describe the people who live in an area." },
      { category: "policy", key: "Viewings", value: "about twenty minutes, with one of our team at the property" },
    ],
  },
  {
    slug: "muddy-paws-grooming",
    name: "Muddy Paws Grooming",
    country: "US",
    timezone: "America/New_York",
    vertical: "pet_care",
    settings: {
      // The names on the price list, and the shorter ones people say.
      serviceMinutes: { "Full groom, small dog": 90, "Full groom, medium dog": 120, "Full groom, large dog or doodle": 180, "Small dog": 90, "Medium dog": 120, "Large dog": 180, "Doodle": 180, "Nail trim": 30 },
      businessName: "Muddy Paws Grooming",
      agentName: "Casey",
      tone: "warm",
      priceFloor: 0,
      priceCeiling: 300,
      currency: "USD",
      autoSendThreshold: 0.75,
      // A dog hurt after a groom, or one that bites, is the owner's call.
      escalationTriggers: ["cut my dog", "nicked", "dog is limping since", "bitten", "has bitten", "bit someone", "bite history"],
      asrContext: "this is a dog grooming salon: 'goldendoodle', 'cockapoo', 'shih tzu', 'bichon', 'schnauzer', " +
        "'de-shed', 'dematting' and 'sanitary trim' are breeds and grooming terms ('golden noodle' is 'goldendoodle', " +
        "'shits zoo' is 'shih tzu')",
      bookingNoun: "grooming appointment",
      outboundReasons: {
        full_groom: "a full groom for your dog",
        bath: "a bath and brush for your dog",
        puppy: "a first visit for your puppy",
      },
      domainTerms: [
        "dog", "dogs", "puppy", "groom", "grooming", "groomed", "bath", "nails", "nail trim", "haircut", "matted",
        "mats", "shedding", "doodle", "goldendoodle", "poodle", "coat", "breed",
      ],
    },
    location: {
      name: "Muddy Paws Grooming, Columbus", addressLine1: "100 Example Ave", city: "Columbus",
      region: "OH", postalCode: "43215", phone: "+16145550127",
      hours: [2, 3, 4, 5, 6].map((day) => ({ day, open: "08:30", close: "17:00" })),
      serviceArea: ["Columbus", "Dublin", "Westerville"],
    },
    owner: { name: "Jo Whitfield", email: "owner@muddypaws.example" },
    facts: [
      { category: "services", key: "Offered", value: "full dog grooming, bath and brush, nail trim, de-shed treatment, puppy first visit" },
      { category: "services", key: "Not offered", value: "cats, boarding, day care, and anything a vet should do" },
      { category: "pricing", key: "Full groom, small dog", value: "$65" },
      { category: "pricing", key: "Full groom, medium dog", value: "$85" },
      { category: "pricing", key: "Full groom, large dog or doodle", value: "from $110" },
      { category: "pricing", key: "Bath and brush", value: "from $45" },
      { category: "pricing", key: "Nail trim", value: "$18" },
      { category: "pricing", key: "Dematting", value: "$15 for each extra 15 minutes, and we call you before we start" },
      { category: "policy", key: "Vaccines", value: "we need proof of a current rabies vaccination before the first visit" },
      { category: "policy", key: "Health questions", value: "We don't give pet health advice; please ask your vet about skin, pain or illness." },
      { category: "policy", key: "Nervous dogs", value: "tell us when you book; we go slowly and take breaks. We need to know before the visit if a dog has ever bitten anyone." },
      { category: "policy", key: "Cancellation", value: "free up to 24 hours before" },
      { category: "policy", key: "How long it takes", value: "about an hour and a half for a small dog, two hours for a medium dog and three hours for a large dog or doodle" },
      { category: "products", key: "How it works", value: "drop your dog off, and we text you when they are ready; the groomer confirms the price when they see the coat" },
    ],
  },
  {
    slug: "willow-salon",
    name: "Willow Street Salon",
    country: "CA",
    timezone: "America/Vancouver",
    vertical: "personal_care",
    settings: {
      bookingsAtOnce: 3, serviceMinutes: { "Cut and blow-dry": 60, "Men's cut": 30, "Children's cut": 30, "Root colour": 120, "Balayage": 180 },
      businessName: "Willow Street Salon",
      agentName: "Tess",
      tone: "warm",
      priceFloor: 0,
      priceCeiling: 600,
      currency: "CAD",
      autoSendThreshold: 0.75,
      // A reaction or a burn needs a person now.
      escalationTriggers: ["allergic reaction", "scalp is burning", "burned my scalp", "burnt my scalp", "ruined my hair"],
      asrContext: "this is a hair salon: 'balayage', 'root colour', 'toner', 'highlights' and 'patch test' are salon terms " +
        "('ballet arch' and 'bally azure' are 'balayage')",
      bookingNoun: "salon appointment",
      outboundReasons: {
        cut: "a cut and blow-dry",
        colour: "having your hair coloured",
      },
      domainTerms: [
        "hair", "haircut", "cut", "trim", "fringe", "bangs", "blow-dry", "colour", "color", "roots", "highlights",
        "balayage", "toner", "stylist", "patch test", "salon",
      ],
    },
    location: {
      name: "Willow Street Salon, Vancouver", addressLine1: "300 Example Street", city: "Vancouver",
      region: "BC", postalCode: "V5Z 1A1", phone: "+16045550158",
      hours: [2, 3, 4, 5].map((day) => ({ day, open: "10:00", close: "19:00" })).concat({ day: 6, open: "09:00", close: "17:00" }),
      serviceArea: ["Vancouver", "Burnaby", "Richmond"],
    },
    owner: { name: "Marisol Vega", email: "owner@willowstreetsalon.example" },
    facts: [
      { category: "services", key: "Offered", value: "cut and blow-dry, men's cut, children's cut, blow-dry, root colour, highlights, balayage, patch test" },
      { category: "services", key: "Not offered", value: "nails, waxing, make-up and hair extensions" },
      { category: "pricing", key: "Cut and blow-dry", value: "$75" },
      { category: "pricing", key: "Men's cut", value: "$45" },
      { category: "pricing", key: "Children's cut", value: "$30, for children under 12" },
      { category: "pricing", key: "Blow-dry", value: "$50" },
      { category: "pricing", key: "Root colour", value: "from $110" },
      { category: "pricing", key: "Balayage", value: "from $240, with a $50 deposit that comes off the bill" },
      { category: "policy", key: "Patch test", value: "New colour clients need a free patch test at least 48 hours before the appointment. We never skip it." },
      { category: "policy", key: "Cancellation", value: "free up to 24 hours before" },
      { category: "policy", key: "How long it takes", value: "a cut and blow-dry takes about an hour, a root colour about two hours and a balayage about three hours" },
      { category: "products", key: "How it works", value: "book a time; for colour, the stylist looks at your hair first and confirms the price before starting" },
    ],
  },
];

async function main() {
  const only = process.argv.slice(2);
  const unknown = only.filter((slug) => !VERTICALS.some((v) => v.slug === slug));
  if (unknown.length) throw new Error(`no such business: ${unknown.join(", ")}`);
  for (const v of VERTICALS.filter((v) => !only.length || only.includes(v.slug))) {
    await db.delete(tenants).where(eq(tenants.slug, v.slug));
    const [tenant] = await db.insert(tenants).values({
      name: v.name, slug: v.slug, country: v.country, timezone: v.timezone,
      vertical: v.vertical, plan: "voice", settings: v.settings,
    }).returning();
    await db.insert(locations).values({
      tenantId: tenant.id, country: v.country, timezone: v.timezone, ...v.location,
    });
    await db.insert(staff).values({ tenantId: tenant.id, email: v.owner.email, name: v.owner.name, role: "owner" });
    await db.insert(knowledgeFacts).values(v.facts.map((f) => ({ tenantId: tenant.id, ...f })));
    console.log(`✓ ${v.slug}: ${v.facts.length} facts`);
  }

  if (only.length) process.exit(0);

  const northside = await db.query.tenants.findFirst({ where: eq(tenants.slug, "northside-hvac") });
  if (northside) {
    await db.update(tenants)
      .set({ settings: { ...(northside.settings ?? {}), ...NORTHSIDE_VOICE } })
      .where(eq(tenants.id, northside.id));
    console.log("✓ northside-hvac: voice settings moved into the tenant");
  }
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
