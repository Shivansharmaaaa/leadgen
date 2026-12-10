import { claimsBooking, agreedSlot } from "@/server/agent/voice-turn";
const slots = [
  { label: "Tuesday 27 Oct, 9:30 AM", starts_at: "2026-10-27T09:30:00-04:00" },
  { label: "Tuesday 27 Oct, 10:00 AM", starts_at: "2026-10-27T10:00:00-04:00" },
];
const said = "I've got that down. So, just to confirm, we have a booking for Tuesday at 9:30 AM with you, Shivansh, on the line. Is that correct?";
const checks: [string, boolean][] = [
  ["claim in Shivansh's call is detected", claimsBooking(said)],
  ["a question is not a claim", !claimsBooking("Shall I book you for Tuesday at 9:30 AM?")],
  ["slot resolved to 9:30", agreedSlot(slots, "yes book it", [said])?.starts_at === slots[0].starts_at],
  ["'the second one' picks 10:00", agreedSlot(slots, "the second one please", [])?.starts_at === slots[1].starts_at],
  ["no time agreed -> no slot", agreedSlot(slots, "yes book it", ["Can I get your name?"]) === null],
];
for (const [n, ok] of checks) console.log(ok ? "PASS" : "FAIL", n);
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
