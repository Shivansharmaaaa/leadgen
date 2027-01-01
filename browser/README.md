# Browser agent

An agent that works in your own Chrome, with your logins, the way Claude in Chrome does.
You run it from a terminal. The customer-facing agent has no access to it.

```
npm run browser  ──  ~/.leadgen/browser.sock  ──  host.mjs  ──  extension  ──  your tabs
(agent + model)      (your user only)             (started       (chrome.debugger)
                                                   by Chrome)
```

## Set up (once)

1. `npm run browser:setup`
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose `browser/extension`.

Run step 1 again after changing `host.mjs` or moving to another version of Node, then reload the extension.

## Use

`npm run browser -- "Open example.com and tell me what it is for"`

- It asks before each new site, for that run only. If the address carries more than the site, it is shown.
- It asks before every click, all typing and every choice from a dropdown list, and names the site each time.
  The exceptions are ordinary links, which it opens by address, and tabs within a page. Links that look like
  "delete" or "log out" (in seven European languages), links it cannot read, and links that act on the page
  they are on do ask.
- It also asks when the agent writes an address itself after reading another site, since an address can carry
  what was read.
- A no is final for that run: the same question is not asked twice.
- It never fills in passwords, card details or one-time codes, and never types a card number into any field.
- It uses only tabs it opened, or that those tabs opened, in a blue "Leadgen" group.
- To stop it: Ctrl-C, or **Cancel** on Chrome's "started debugging this browser" bar. Either ends the task.
- Actions, including typed text, are logged to `data/browser-log.jsonl` (git-ignored). Page content is not,
  apart from the names of things it asked about and the addresses it visited.
- It ends with "Done." or "Not finished." (exit code 1). "Done" is the model's claim, and is only accepted
  after it has read a page since its last action. It stops by itself after 50 steps, or sooner when it keeps
  repeating a step that does not work, and says what it found so far.

Text from the pages it reads goes to the configured model: to Anthropic when `ANTHROPIC_API_KEY` is set,
otherwise to Ollama on this computer.

After an update, run `npm run browser:setup` again and reload the extension on `chrome://extensions`.
The command checks the extension's version and says so if you forget.

## Embedded frames

Booking and payment widgets are often frames from another site. The agent sees a list of a page's frames and
can read and use one like a page, under stricter rules:

- The frame's own site must be approved, and so must every page around it. The question names both.
- Every click in a frame asks, links and tabs included, and the question says which site the frame is from.
- Before a click it checks, in the frame and in every page around it, that nothing else covers that spot.
  Before typing it checks that the cursor is in that field of that frame.
- A frame that hides where it comes from (a sandboxed frame without an address) cannot be used.

## Limits

- macOS and Google Chrome only, on the computer the agent runs on. A cloud deployment cannot use it.
- One agent and one Chrome profile at a time.
- It reads page structure, not pictures. It cannot upload or download files, or drag.
- Files that its tabs start to download are removed. Chrome does not let an extension forbid them, so a small
  file can be in your downloads folder for a moment. They are matched by address within a few seconds, so your
  own download of the very same address at that moment would be removed too. This is what the extension's
  "downloads" permission is for.
- A yes/no dialog from the page (`confirm`) is always answered no, so a step that needs a yes is yours to do.
- The word lists that spot risky links cover English, Spanish, French, German, Portuguese, Italian and Dutch.
  Links in other alphabets always ask; other languages in Latin letters are not covered. A site that changes
  something when an ordinary link is opened can still do so without a question.
- Fields for passwords, cards and codes are spotted by type, name and label. A field that is labelled as
  something else is not; the question before typing shows the exact text, so check it.
- An approved site covers both `http://` and `https://`. A page can send a tab on to another site before you
  are asked; nothing is read or done there until you say yes.
- A button's name is what the page says it is. The question shows where it is and, when a form sends to another
  site, where that is, but it cannot show what the site will do.
- Any program running as you on this Mac can reach the socket while Chrome is open.

## Tests

`npm run browser:test` needs no Chrome. Besides the rules, it runs the real extension code in a stand-in for
Chrome (`scripts/browser-fake-chrome.ts`) and whole tasks of many steps with a scripted model.

`npm run browser:test:chrome` runs the extension, the native host and two whole tasks (with a scripted model) in
a real Chrome with a throwaway profile, in about a minute and a half. No window is shown; set `SHOW_BROWSER=1`
to watch. It uses the installed Google Chrome. For another build, such as Chrome for Testing, give its program:

```
CHROME_PATH="/path/to/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" npm run browser:test:chrome
```

All of it passed in Chrome for Testing on 1 January 2027, without a window. It has **not** been run in the
installed Google Chrome with version 0.2 of the extension, and no task has been run with a real model. Pressing
**Cancel** on Chrome's debugging bar is not covered: only what happens after it is.
