import { TRADES as FORM } from "@/server/features/demo-request";
import type { signs } from "./fonts";
import { TRADES } from "./trades";

/**
 * A page for one kind of business, at /for/<slug>. From docs/FIELDS.md, which
 * is research, not customers: nothing here may claim a customer, a result or a
 * number of missed calls. "ask" is what the business's own callers ring about.
 */
export type Kind = {
  slug: string; name: string;
  /** Which shop's colours and lettering it borrows. */
  sign: keyof typeof signs; board: string;
  title: string; description: string; headline: string; intro: string;
  /** Overrides the street's example call. */
  call?: string[];
  ask: string[]; person: string[];
  questions: { q: string; a: string }[];
  /** The demo form's answer to "Kind of business". */
  form: (typeof FORM)[number];
};

const PRICE = "It’s told to give only the prices on your list. If one isn’t there, it says you’ll confirm it.";

export const KINDS: Kind[] = [
  {
    slug: "garages", name: "Garages", sign: "garage", board: "Garage", form: "Garage or car services",
    title: "An AI front desk for garages", headline: "Who answers when everyone’s under a car?",
    description: "Leadgen answers a garage’s calls, asks what the car is doing, and books it in. It never says a car is safe to drive.",
    intro: "It picks up while your hands are full, finds out what the car is doing, and books it in. You finish the job you’re on.",
    ask: ["How much is a service?", "Can you do my MOT?", "Any slots today?", "What’s this warning light?", "Do you have a courtesy car?"],
    person: ["Brakes or steering that have failed", "A breakdown in a live lane", "A bill they don’t agree with", "A yes to extra work"],
    questions: [
      { q: "You can’t quote without seeing the car.", a: `And it shouldn’t. It books the car in for you to look at. For fixed jobs, like an MOT, it can say your price. ${PRICE}` },
      { q: "What if they ask whether it’s safe to drive?", a: "It’s told never to say that a car is safe, and never to guess what’s wrong. It offers them a time to have it checked instead." },
      { q: "Will it know what a DPF is?", a: "You give it your services in your own words, and it works from those. Strange names are harder to hear over a phone line than on a page, so we’d try your real ones in the demo." },
    ],
  },
  {
    slug: "dog-groomers", name: "Dog groomers", sign: "pets", board: "Groomer", form: "Vet or pet care",
    title: "An AI front desk for dog groomers", headline: "The phone rings. Your hands are full of dog.",
    description: "Leadgen answers a dog groomer’s calls and messages, asks about the breed and the coat, and books the visit. It gives no pet health advice.",
    intro: "It answers while you’re mid-groom, asks about the breed and the coat, and books the visit. Nobody has to dry their hands.",
    ask: ["How much for my breed?", "When’s your next slot?", "Do you take cats?", "Which vaccines does she need?", "He’s nervous. Is that okay?"],
    person: ["A dog hurt or unwell after a groom", "A dog that has bitten", "A very old dog, or a badly matted one", "Anything about a pet’s health"],
    questions: [
      { q: "My clients text me.", a: "It’s built to answer texts and website chat as well as calls, and it’s the same diary behind all of them. You can read every conversation and take over." },
      { q: "I’m already full.", a: "Then you may not need this. It could still tell people when your next free slot is, so you don’t stop a groom to say it yourself." },
      { q: "Will it know a doodle takes longer?", a: "Yes, if you tell it. Each service has its own length, so a full doodle groom can take three hours of the diary and a nail trim fifteen minutes. It asks about breed, size and coat, but on a borderline dog, check it picked the right one." },
    ],
  },
  {
    slug: "letting-agents", name: "Letting agents", sign: "homes", board: "Lettings", form: "Property",
    title: "An AI front desk for letting agents", headline: "Who takes viewing requests after you close?",
    description: "Leadgen answers a letting agent’s calls, books viewings and takes repair reports. It never chooses between tenants.",
    intro: "Most people can only ring about a flat once they’ve finished work. It answers then too, books the viewing, and takes down repairs.",
    ask: ["Is it still available?", "Can I see it on Saturday?", "What’s the deposit?", "Are pets allowed?", "How do I report a repair?"],
    person: ["Any decision about an applicant", "Fire or flood", "Rent they can’t pay, or an eviction", "A complaint about how they were treated"],
    questions: [
      { q: "What if a tenant smells gas?", a: "It gives a fixed safety message, not one it makes up: leave the building, don’t switch anything on or off, and ring the emergency number from outside. Then it texts whoever is on call, once you’ve added their mobile." },
      { q: "Does it choose tenants?", a: "No. It books viewings and takes messages. Who gets the home is your decision, and it should never be this software’s." },
      { q: "How does it know what’s still to let?", a: "From the list you give it. It can’t read your property software yet, so somebody has to take a let home off the list." },
    ],
  },
  {
    slug: "removals", name: "Removals", sign: "florist", board: "Removals", form: "Other",
    title: "An AI front desk for removals firms", headline: "Who takes the next job while you’re carrying this one?",
    description: "Leadgen answers a removals firm’s calls, asks what is moving and when, and books the survey. It never gives a binding price.",
    intro: "On a moving day nobody is near the phone. It answers, asks what’s moving, where and when, and books the survey.",
    call: [
      "How much to move a two-bed flat?", "It depends what’s in it, so the team will work that out at a survey. Where are you moving from and to?",
      "Leeds to York. The end of the month.", "Got it. For the survey I have Thursday at 10 AM or Thursday at 3 PM. Which suits you?",
      "Three o’clock.", "And what name should I put it under?", "Nadia.", "Thanks, Nadia. Your survey’s booked for Thursday at 3 PM.",
    ],
    ask: ["How much for a two-bed?", "Are you free on the 28th?", "Do you pack for us?", "Are you insured?", "Can you take a piano?"],
    person: ["Something broken or missing", "A change on the day", "A fixed price for the whole move", "Anything hazardous, or a move abroad"],
    questions: [
      { q: "Will it quote the wrong price?", a: "Keep the price of a whole move off its list and it has none to give: it’s told never to make one up. It books the survey, and you give the price." },
      { q: "Can it tell if we’re free that day?", a: "It offers times that are open in its diary. The longest booking is eight hours, so we’d suggest it books your surveys and you put the moves in yourself." },
      { q: "Half our calls are people comparing prices.", a: "Then it can take those, and ask each one the date, the distance and the size of the home. You ring back the ones you want." },
    ],
  },
  {
    slug: "plumbers", name: "Plumbers", sign: "plumber", board: "Plumber", form: "Plumbing",
    title: "An AI front desk for plumbers", headline: "It rings when both hands are in a wall.",
    description: "Leadgen answers a plumber’s calls, asks what’s leaking and how badly, and books the visit or texts whoever is on call.",
    intro: "It answers, asks what’s leaking and how badly, and books the visit. If it can’t wait, it texts whoever is on call.",
    ask: ["Can somebody come today?", "What’s your call-out fee?", "Do you cover my area?", "My water heater’s leaking.", "How much to fit a tap?"],
    person: ["Someone who smells gas", "Water they can’t stop", "A complaint, or a refund", "A caller who asks for a person"],
    questions: [
      { q: "Can it wake me for a real emergency?", a: "Yes, once you’ve added the on-call mobile. It sends a text, so it won’t ring you, and it can’t be right about every emergency. Ordinary messages wait until you open." },
      { q: "Will it send me jobs I don’t do?", a: "You tell it what you do and where. It works from that list, and it’s told not to agree to work that isn’t on it." },
      { q: "Does it give prices?", a: PRICE },
    ],
  },
  {
    slug: "heating-engineers", name: "Heating engineers", sign: "heating", board: "Heating", form: "Heating and cooling (HVAC)",
    title: "An AI front desk for heating engineers", headline: "The first cold night. Everyone rings at once.",
    description: "Leadgen answers a heating firm’s calls, asks what the system is doing, and books the visit. Gas and danger get a fixed safety message.",
    intro: "It answers, asks what the boiler or furnace is doing, and books the visit, so you can stay with the job in front of you.",
    ask: ["The heating won’t come on.", "There’s a red light flashing.", "How much is a service?", "Can somebody come tonight?", "Do you work on my make?"],
    person: ["Someone who smells gas", "A carbon monoxide alarm", "No heat with a baby or somebody frail at home", "A complaint, or a refund"],
    questions: [
      { q: "What does it do if someone smells gas?", a: "It gives a fixed safety message, not one it makes up: leave the house, don’t switch anything on or off, and ring 911 (999 in the UK) or the gas company from outside. Then it texts whoever is on call, once you’ve added their mobile." },
      { q: "Will it tell people what’s wrong with the boiler?", a: "No. It’s told never to guess at a fault or suggest a repair to try at home. It asks what they can see, writes it down and books the visit." },
      { q: "Can it put calls in my job software?", a: "It can send bookings on through a webhook or Zapier. It can’t read or write to ServiceTitan or Jobber directly yet." },
    ],
  },
  {
    slug: "salons", name: "Salons and barbers", sign: "salon", board: "Salon", form: "Salon, spa or fitness",
    title: "An AI front desk for salons and barbers", headline: "You can’t stop mid-haircut to say you’re free at three.",
    description: "Leadgen answers a salon’s calls and messages, offers open times and books them, while you look after the person in the chair.",
    intro: "It answers, offers the times you have, and books one. The person in your chair keeps your attention.",
    ask: ["Any chance of Friday?", "How much is a colour?", "Do I need a patch test?", "Is Jo in on Saturday?", "Can I move my appointment?"],
    person: ["A reaction to a treatment", "A cut or colour they’re unhappy with", "A refund", "Any medical question"],
    questions: [
      { q: "Will it skip the patch test?", a: "Put your patch test rule in its facts and it’s told to answer from them. It won’t be right every time, so keep checking new colour clients yourself." },
      { q: "A colour takes three hours.", a: "Then give it three hours. Each service on your list has its own length, and you say how many bookings can run at once. It only offers times that fit." },
      { q: "We have online booking already.", a: "Keep it. This is for the people who ring or text instead. If hardly anybody does, you don’t need it." },
    ],
  },
];

export const findKind = (slug: string) => KINDS.find((k) => k.slug === slug);
export const callFor = (k: Kind) => k.call ?? TRADES.find((t) => t.id === k.sign)!.call;
