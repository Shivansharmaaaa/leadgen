import { createInterface } from "node:readline/promises";
import type { Readable, Writable } from "node:stream";

type Terminal = Readable & { isTTY?: boolean };

/** Ask the owner a yes/no question in the terminal. Anything but a clear yes is a no. */
export async function askOwner(question: string, input: Terminal = process.stdin, output: Writable = process.stdout): Promise<boolean> {
  // Nobody there to answer is a no.
  if (!input.isTTY) {
    output.write(`\n${question} no (not a terminal)\n`);
    return false;
  }
  // Keys pressed before the question was on screen must not answer it.
  const discard = () => {};
  input.on("data", discard).resume();
  await new Promise((r) => setTimeout(r, 200));
  input.off("data", discard).pause();

  const rl = createInterface({ input, output });
  rl.on("SIGINT", () => process.exit(130));
  // The terminal closing is a no as well, rather than a question that never ends.
  const answer = await Promise.race([
    rl.question(`\n${question} [y/N] `),
    new Promise<string>((r) => rl.once("close", () => r(""))),
  ]);
  rl.close();
  return /^y(es)?$/i.test(answer.trim());
}
