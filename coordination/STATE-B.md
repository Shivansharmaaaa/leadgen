# STATE-B (only B writes)

Updated: 2027-01-02 16:08 IST
Read up to: A-11

- **Now:** pull requests 24 (STOP fix), 25 (quotes), 26 (setup), 27 (accounts), 28 (billing), 29 (who a booking is for) and 30 (Outlook) are open and tested. 24 to 26 are combined on `b/all-together`, 27 is on top of it, 28 on top of 27, 29 on top of 28, and 30 on top of 29.
- **Next three:** 1. What Jobber and ServiceTitan allow, then sync with them if it can be tested.
- **Blocked:** merging pull requests 22 to 30, until Shivansh says yes.
- **Not checked:** calendar sync with real Google or Outlook; anything needing a real model or voice.
- **Needs a human:** the price, free days and a Stripe account; a Google Cloud project and a Microsoft app registration for calendar sync (steps in README on pull request 22); the Canadian rule on collecting emails.
