import { makeSpoken, onlyRealTimes, plainer, saysBack } from "@/server/agent/spoken";

/** What a small model writes, made to sound like somebody on the phone. The lines are from real test calls. Run: npm run spoken:test */
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${ok || !detail ? "" : `  — ${detail}`}`);
  if (!ok) failures++;
}
const reply = (heard: string, lines: string[], before: string[] = []) => {
  const s = makeSpoken(heard, before);
  const out = lines.map((l) => s.next(l)).filter(Boolean);
  return (out.length ? out : [s.leftover()]).join(" ");
};

console.log("\nDoesn't say the caller's words back");
const NOISE = "My furnace is making a banging noise, can someone come out?";
check("the fault", saysBack("Your furnace is making a banging noise.", NOISE));
check("told over two turns", saysBack("The heating is not working properly and it's blowing cold air.", "our heating stopped last night No, it's just blowing cold air"));
check("with 'instead' and 'at all' added", saysBack("So your heating system isn't heating at all, but instead, it's blowing cold air.", "our heating stopped last night No, it's just blowing cold air"));
check("'You're saying that …'", saysBack("You're saying that the connection is stable and you can hear me clearly.", "yeah this is looking good now"));
check("'You're considering your options.'", saysBack("You're considering your options.", "I'd need to think about it"));
for (const [line, heard] of [
  ["Yes, we do furnace repairs.", "do you do furnace repairs"], ["Just to confirm, that's Tuesday at 10 AM.", "Tuesday at 10 please"],
  ["The diagnostic visit is $89.", "how much is the diagnostic visit"], ["Is it still making the banging noise?", NOISE],
  ["I'm so sorry to hear that.", "my furnace stopped"], ["Sounds like you need a technician, so we'll send one.", "it is broken"],
  ["We can come out for a banging furnace.", NOISE],
]) check(`kept: ${line}`, !saysBack(line, heard));

for (const [line, heard] of [
  ["Yes, dental cleaning is covered by insurance.", "is dental cleaning covered by insurance"],
  ["The diagnostic visit is free for seniors.", "is the diagnostic visit free for seniors"],
  ["No, nail trimming isn't included in the full groom.", "is nail trimming included in the full groom?"],
  ["Nail trimming is included in the full groom.", "Hi, is nail trimming included in the full groom?"],
  ["Your water heater isn't covered by the warranty.", "my water heater is covered by the warranty"],
  ["Pets are allowed in the flat.", "I like the flat. are pets allowed in the flat"],
  ["Just to confirm, you want the visit at your mother's house?", "can someone go to my mother's house"],
]) check(`an answer is kept: ${line}`, !saysBack(line, heard));

console.log("\nAsks one thing, then waits");
check("the rest of an interrogation is dropped",
  reply(NOISE, ["A banging noise from your furnace sounds concerning.", "How long has it been doing that?", "Is it constant or intermittent?", "We have times today."]) === "How long has it been doing that?",
  reply(NOISE, ["A banging noise from your furnace sounds concerning.", "How long has it been doing that?", "Is it constant or intermittent?", "We have times today."]));
check("'Or ten?' is the same question", reply("morning", ["Does 9:30 work?", "Or 10?"]) === "Does 9:30 work? Or 10?");
check("a booking is always announced", reply("yes", ["Anything else?", "You're booked for 10 AM."]).includes("booked"));
const tool = makeSpoken("any times", []);
tool.next("Shall I check the times?"); tool.resume();
check("the times found after a question are heard", tool.next("I have 9:30 or 10.") === "I have 9:30 or 10.");

check("a tool's name is never spoken", reply("any times", ["I have 10 AM.", "Both are available slots from check_availability."]) === "I have 10 AM.");

console.log("\nDoesn't repeat itself, and is never silent");
const ASK = "Have you noticed any issues or problems lately?";
check("the same question twice running", reply("you can hear me", ["Glad that's working.", ASK], [ASK]) === "Glad that's working.");
check("unless asked to say it again", reply("sorry, say that again?", [ASK], [ASK]) === ASK);
check("its only line is said, not silence", reply(NOISE, ["Your furnace is making a banging noise."]).length > 0);

console.log("\nOffers only times that are in the diary");
const OPEN = [{ label: "Saturday 2 Jan, 10:00 AM" }, { label: "Saturday 2 Jan, 10:30 AM" }];
const offer = (line: string, known = "", slots = OPEN) => onlyRealTimes(line, slots, known);
const REAL = "I have Saturday at 10 AM or 10:30 AM.";
check("a made-up day becomes the real offer", offer("We have availability on Tuesday at two thirty or Thursday from nine to eleven.") === REAL, String(offer("We have availability on Tuesday at two thirty.")));
check("a made-up hour too", offer("We have a 2:00 PM slot on Saturday.") === REAL);
check("a real offer is untouched", offer("We've got two slots, 10 AM or 10:30 AM on Saturday.") === "We've got two slots, 10 AM or 10:30 AM on Saturday.");
check("offers to look when the diary wasn't read", offer("I have Tuesday at 2 PM free.", "", []) === "Want me to check what times we have?");
check("no 'as we discussed' to a first-time caller", reply("I was thinking about a heat pump", ["Again, I just wanted to follow up on what we discussed earlier.", "What do you have now?"]) === "What do you have now?");
check("one offered earlier still stands", offer("I can do Tuesday at 2 PM.", "How about Tuesday at 2 PM?", []) === "I can do Tuesday at 2 PM.");
for (const s of ["We're open from 8 AM to 6 PM.", "I have you down for Tuesday at 2 PM.", "The visit is $89."]) check(`untouched: ${s}`, offer(s) === s);

console.log("\nEveryday words");
for (const [from, to] of [
  ["However, we can proceed with the repair.", "But we can go ahead with the repair."],
  ["I'm so sorry to hear that your heating stopped working, especially with a newborn at home.", "I'm so sorry to hear that."],
  ["I understand your concern about cost.", "I hear you."],
  ["Would you like to schedule an appointment?", "Would you like to book a time?"],
  ["I have 10:00 AM and 2:30 PM.", "I have 10 AM and 2:30 PM."],
  ["Yes, it is.", "Yes, it is."], ["Yes, I will.", "Yes, I will."], ["It is $89.", "It is $89."],
  ["I am an AI assistant for Northside.", "I'm an AI assistant for Northside."],
]) check(from, plainer(from) === to, plainer(from));

console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
process.exit(failures ? 1 : 0);
