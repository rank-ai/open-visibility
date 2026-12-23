---
name: did-it-work
description: Compare AI's answers before and since a page went live, and say plainly whether it helped. Use for "did it work", "what changed" or a report to share.
---

1. Call `progress`. If no page is noted, ask which page went live and for which question, then run `./visibility live <address> --question "..." --date YYYY-MM-DD`.
2. If there are no answers since that day, run `./visibility ask` and show the user the price. Add `--yes` only after they say to go ahead.
3. For each page, say in two or three sentences:
   - The count before and the count since, such as "0 of 12, then 5 of 12".
   - Whether that is more than luck. "ahead" is, "close" is not, and "few" means ask again with more `--samples`.
   - Whether the user's other questions moved too. If they did, the page may not be the reason.
   - Whether AI now cites the page itself.
4. End with one next step: leave it, fix the page, or go on to the next question.

Never call a change a win when it is "close" or "few". If the user wants something to share, write it as one page with the dates, the counts and the answers behind them.
