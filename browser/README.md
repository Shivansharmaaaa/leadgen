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

- It asks before each new site, for that run only.
- It asks before every click and all typing. The exceptions are ordinary links, which it opens by
  address, and tabs within a page. Links that look like "delete" or "log out" do ask.
- It never fills in passwords, card details or one-time codes.
- It uses only tabs it opened, in a blue "Leadgen" group.
- To stop it: Ctrl-C, or **Cancel** on Chrome's "started debugging this browser" bar.
- Actions, including typed text, are logged to `data/browser-log.jsonl` (git-ignored). Page content is not.

Text from the pages it reads goes to the configured model: to Anthropic when `ANTHROPIC_API_KEY` is set,
otherwise to Ollama on this computer.

## Limits

- macOS and Google Chrome only, on the computer the agent runs on. A cloud deployment cannot use it.
- One agent and one Chrome profile at a time.
- It reads page structure, not pictures. It does not see embedded frames from the page, and cannot
  choose from dropdown lists, upload files or drag.
- The word lists that spot risky links are English. A site that changes something when an ordinary
  link is opened can still do so without a question.

## Tests

`npm run browser:test` needs no Chrome. `npm run browser:test:chrome` opens the installed Chrome
with a throwaway profile for a few seconds.
