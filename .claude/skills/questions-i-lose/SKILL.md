---
name: questions-i-lose
description: List the customer questions where AI names a competitor and never the user's company, with who gets named and what AI read. Use to find gaps or decide what to work on.
---

1. Call `missing_questions`.
2. For the three most one-sided, call `question` with the id to see each AI's answer and the pages it cited.
3. Give a table: the question, who comes up and in how many answers, the site cited most, and `yourSite`, which says whether AI found the user's own site. Then one sentence on what those questions share, if they share something.
4. End with what to do about the most one-sided one. If AI never found the site, it needs a page: `/write-the-page`. If AI found or cited a page and still left them out, that page needs work: `/fix-a-page`.

If there is a `note`, say what it says first. Keep the counts beside the names. One answer from each AI is a hint, so say so when `answers` is under 10.
