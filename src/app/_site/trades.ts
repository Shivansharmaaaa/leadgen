import type { signs } from "./fonts";

export type Trade = {
  id: keyof typeof signs; sign: string;
  /** How far the roof sits below the top, as a share of the street's width. */
  top: number;
  /** The lettering, same unit. */
  size: number;
  /** An example call, starting with the caller. They take turns. */
  call: string[];
};

/** Eight signs on the street, each with a call we wrote. Leadgen only says what it can really do: ask, offer open times, book. */
export const TRADES: Trade[] = [
  { id: "pets", sign: "Pets", top: 27, size: 6.2, call: [
    "Do you do cockapoos? Mine’s in a right state.", "We do. How old is she, and is there much matting?",
    "She’s three. A bit matted behind the ears.", "Got it. I have Thursday at 9 AM or Thursday at 1 PM. Which suits you?",
    "One o’clock.", "And what name should I put it under?", "Priya.", "Thanks, Priya. You’re booked for Thursday at 1 PM."] },
  { id: "salon", sign: "Salon", top: 42, size: 6.6, call: [
    "Any chance of a colour on Friday?", "New colour clients need a free patch test first. Have you had colour with us before?",
    "Yeah, loads of times.", "Lovely. I have Friday at 11 AM or Friday at 3 PM. Which suits you?",
    "Three, please.", "And what name should I put it under?", "Jo.", "Thanks, Jo. You’re booked for Friday at 3 PM."] },
  { id: "garage", sign: "Garage", top: 40, size: 7.4, call: [
    "There’s a grinding noise every time I brake.", "Nobody can judge that over the phone, so please don’t drive it until it’s been checked. Shall I find you a time?",
    "Yes, as soon as you can.", "I have Thursday at 8:30 AM or Thursday at 2 PM. Which suits you?",
    "Half eight.", "And what name should I put it under?", "Marcus.", "Thanks, Marcus. You’re booked for Thursday at 8:30 AM."] },
  { id: "plumber", sign: "Plumber", top: 40, size: 6, call: [
    "My water heater’s leaking on the garage floor.", "Okay. Is it a slow drip or a steady flow?",
    "Slow drip. I’ve put a bucket under it.", "Got it. I have Tuesday at 10 AM or Tuesday at 2 PM. Which suits you?",
    "Ten’s good.", "And what name should I put it under?", "Dana.", "Thanks, Dana. You’re booked for Tuesday at 10 AM."] },
  { id: "florist", sign: "Florist", top: 40, size: 7.2, call: [
    "I’m getting married in June and I need flowers.", "Congratulations! What’s the date, and roughly how many tables?",
    "The twelfth. About ten tables.", "Lovely. The florist can talk it through with you. I have Wednesday at 10 AM or Wednesday at 4 PM.",
    "Four works.", "And what name should I put it under?", "Ella.", "Thanks, Ella. You’re booked for Wednesday at 4 PM."] },
  { id: "heating", sign: "Heating", top: 40, size: 5.4, call: [
    "It’s freezing in here. The heating won’t come on.", "I’ll treat that as urgent. Is there a light or a code showing on the boiler?",
    "There’s a red light flashing.", "Okay, I’ll pass that on. The earliest I have is today at 2 PM, or today at 4 PM. Which suits you?",
    "Two, please.", "And what name should I put it under?", "Sam.", "Thanks, Sam. You’re booked for today at 2 PM."] },
  { id: "tutor", sign: "Tutor", top: 42, size: 6.4, call: [
    "My son’s falling behind in maths. Do you have space?", "Let me look. What year is he in?",
    "Year nine.", "I have Tuesday at 4:30 PM or Thursday at 5 PM for a first lesson. Which suits you?",
    "Tuesday.", "And what name should I put it under?", "Ruth.", "Thanks, Ruth. You’re booked for Tuesday at 4:30 PM."] },
  { id: "homes", sign: "Homes", top: 24, size: 4, call: [
    "Is the two-bed on Mill Road still free to view?", "It’s still listed. When would you like to see it?",
    "This week, if I can.", "I have Wednesday at 5 PM or Saturday at 11 AM. Which suits you?",
    "Saturday.", "And what name should I put it under?", "Leo.", "Thanks, Leo. You’re booked to see it on Saturday at 11 AM."] },
];
