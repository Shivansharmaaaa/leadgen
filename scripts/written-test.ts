import { tidyWritten } from "@/server/agent/written";
import type { Channel } from "@/server/core/types";

/**
 * Texts and web chat: no saying the customer's words back, one question at a
 * time, and nothing that informs is ever lost. The replies are written in the
 * style small models use. Run: npm run written:test
 */
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${ok || !detail ? "" : `  — ${detail}`}`);
  if (!ok) failures++;
}
const tidy = (heard: string, reply: string, channel: Channel = "sms", first = false) => tidyWritten(reply, { channel, heard, first });
const becomes = (label: string, heard: string, reply: string, want: string) => { const got = tidy(heard, reply); check(label, got === want, JSON.stringify(got)); };
const stays = (label: string, heard: string, reply: string, channel?: Channel, first?: boolean) => { const got = tidy(heard, reply, channel, first); check(label, got === reply, JSON.stringify(got)); };

console.log("\nDoesn't say their words back");
becomes("a furnace", "My furnace is making a banging noise. Can someone come out?",
  "Your furnace is making a banging noise. We can send someone out. Is it still running?", "We can send someone out. Is it still running?");
becomes("a dog", "My dog has matted fur behind his ears", "So your dog has matted fur behind his ears. We can brush that out.", "We can brush that out.");
becomes("'It sounds like you're …'", "the brakes on my car are squealing", "It sounds like you're having trouble with squealing brakes. We can look at them tomorrow.", "We can look at them tomorrow.");
becomes("the rest of a paragraph survives", "the tap in my kitchen is leaking", "Thanks for the message.\n\nThe tap in your kitchen is leaking. We cover that.\n\nIs it dripping or running?",
  "Thanks for the message.\n\nWe cover that.\n\nIs it dripping or running?");

console.log("\nNever loses an answer");
for (const [heard, reply] of [
  ["is dental cleaning covered by insurance", "Yes, dental cleaning is covered by insurance. Want to book one?"],
  ["Is the first visit free for new patients?", "The first visit is free for new patients. Want to book one?"],
  ["are pets allowed in the flat on mill road", "Pets are allowed in the flat on Mill Road. Would you like to see it?"],
  ["do you do gel nails and pedicures", "Gel nails and pedicures are both on the menu. Which day suits you?"],
  ["my boiler is covered by the warranty", "Your boiler isn't covered by the warranty. Shall I explain why?"],
  ["the blue dress in size 12", "The blue dress in size 12 is $45. Want it held?"],
  ["my order hasn't arrived", "Your order hasn't arrived because the courier missed you. It comes tomorrow."],
  ["how much is a full groom for a big dog", "A full groom for a big dog is $80. Is he used to clippers?"],
  ["my tooth hurts", "I'm sorry your tooth hurts. We can see you today."],
]) stays(heard, heard, reply);

console.log("\nAsks one thing");
becomes("an interrogation", "my AC isn't cooling", "Sorry about that. How old is it? Is it making a noise? Have you checked the filter?", "Sorry about that. How old is it?");
becomes("the question that books them is the one kept", "my AC isn't cooling", "How old is it? I have Tuesday at 9 AM. Does Tuesday at 9 AM work for you?", "I have Tuesday at 9 AM. Does Tuesday at 9 AM work for you?");
becomes("small talk gives way", "hi, I need a haircut", "Hi! How are you? We'd love to help. Is it a cut or a colour?", "Hi! We'd love to help. Is it a cut or a colour?");
becomes("the reason goes with its question", "I want to book", "Does Friday at 2 PM work? What's your address? We'll need it to send someone. The visit is $89.", "Does Friday at 2 PM work? The visit is $89.");
stays("'Or Wednesday?' is the same question", "any times?", "Does Tuesday work? Or Wednesday?");
stays("what comes after the question stays", "how much is it", "Is it for one room or two? One is $60 and two are $100.");
stays("one question is left alone", "hi", "Hi! What do you need done?");
stays("two parts of one sentence are left alone", "I'd like to book", "Great, what's your name and the best number to reach you?");
becomes("another language", "Mi aire no funciona", "¡Hola! ¿Cuántos años tiene? ¿Hace ruido?", "¡Hola! ¿Cuántos años tiene?");
stays("… where an echo can't be told from an answer", "mi perro tiene el pelo enredado", "Su perro tiene el pelo enredado. Lo arreglamos.");

console.log("\nLeaves the rest alone");
const ECHO = "My furnace is making a banging noise", TWO = "Your furnace is making a banging noise. How old is it? Is it loud?";
for (const c of ["email", "gbp_review", "voice"] as Channel[]) stays(`${c}`, ECHO, TWO, c);
for (const c of ["whatsapp", "instagram", "messenger", "webchat"] as Channel[]) check(`${c} is checked`, tidy(ECHO, TWO, c) === "How old is it?", tidy(ECHO, TWO, c));
stays("its only line is sent, not nothing", ECHO, "Your furnace is making a banging noise.");
check("writing first about a form, it may name what they asked for", tidy(ECHO, TWO, "sms", true) === "Your furnace is making a banging noise. How old is it?");
stays("a link and a price", "where do I pay", "Pay here: https://pay.example.com/i?id=4&x=1. It's $89.50, due Friday.");
stays("an empty reply", "hi", "");

console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
process.exit(failures ? 1 : 0);
