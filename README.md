# Open Visibility

Get your company named when customers ask ChatGPT, Claude, Gemini and Perplexity for the best option.

The open source alternative to Profound, Peec and Promptwatch. MIT licensed, runs on your own machine, and costs only what the AI companies charge you.

![The overview: how often AI names a company, question by question](docs/screenshot.png)

Open Visibility finds the questions where AI names a competitor and leaves you out. It shows which pages AI read to answer them. Then Claude writes or fixes the page on your own site, checks that AI can read it, and compares the answers from before it went live with the answers since.

1. **Find the questions you lose.** It asks each AI through its official API and stores every full answer with its sources.
2. **See why.** For each one it says whether AI never found your site, found it and cited none of it, or cited it and still put others forward. Every number opens to the answers behind it.
3. **Write or fix the page.** Claude works in your website's own code and asks you for the facts. You review the changes and publish.
4. **Check that it worked.** The same questions, before and since, with the chance of luck worked out.

Nobody can promise that an AI will name you, and this does not. It shows you what to work on and whether it moved.

It runs on your machine, with your own API keys. It needs Node 22.18 or later and has no runtime packages to install. By [Rank.ai](https://www.rank.ai), which also runs a hosted version. Its paid plans ask every day and write and publish the articles for you.

## Five-minute start

See the demo first. It needs no keys:

```sh
git clone https://github.com/rank-ai/open-visibility
cd open-visibility
npm start
```

Open http://localhost:3410. Then write your own config:

```sh
./visibility init
```

It asks for your company, competitors and questions, and writes `visibility.jsonc`. Every setting in that file is explained in place.

Try the whole flow with made-up answers. This sends nothing and costs nothing:

```sh
./visibility ask --practice --yes
./visibility serve
```

For real answers, set the keys you have. An engine without a key is skipped.

```sh
export OPENAI_API_KEY=...
export ANTHROPIC_API_KEY=...
export GEMINI_API_KEY=...
export PERPLEXITY_API_KEY=...

./visibility ask         # shows the calls and the cost, sends nothing
./visibility ask --yes   # asks
./visibility report      # the results in the terminal
```

Have one [Vercel AI Gateway](https://vercel.com/docs/ai-gateway) key? Set `AI_GATEWAY_API_KEY` and it stands in for the first three. Perplexity still needs its own key, because its answers come back from the gateway without their sources.

On Windows, type `node visibility` in place of `./visibility`.

## Use it with Claude or another agent

Open this folder in Claude Code. Allow the `visibility` server when it asks, then type one of these:

| Command | What it does |
|---|---|
| `/set-up` | Reads your site, suggests competitors and questions, writes the config and shows the price |
| `/where-i-stand` | Says how often AI puts you forward, who comes up more, and whether the gap is more than luck |
| `/questions-i-lose` | Lists the questions where AI puts a competitor forward and never you |
| `/what-to-do-next` | Picks one question to win, reads the pages AI cited, and plans the page to write |
| `/write-the-page` | Writes that page in your website's code, with facts it asks you for, and checks it |
| `/fix-a-page` | Finds what stops a page you have from being read or cited, and fixes it |
| `/get-listed` | Finds the outside sites AI cites where you could be included, and drafts what to send |
| `/did-it-work` | Compares the answers before and since a page went live |

Claude never publishes, contacts a site or starts a paid run by itself. Each waits for you.

The commands are plain text in `.claude/skills`. Change them or add your own.

Any other agent that speaks MCP over stdio can start the same server with `node /path/to/this/folder/visibility mcp`. It has six tools: `standing`, `missing_questions`, `question`, `cited_sites`, `progress` and `read_answer`. They only read. None can call a provider, spend money or change a result. With no results yet, they answer from the demo and say so.

What an agent reads goes to the company that runs the agent. Before you let one read saved answers, check the terms under "What each provider allows".

## From a lost question to a page

The same steps work without an agent.

```sh
./visibility check https://acme.com/crm --question "Which CRM is best for a small law firm?"
```

It reads the page and `robots.txt` with fixed rules and sorts what it finds into "In the way", "Worth fixing" and "Fine". It looks at whether the crawlers behind ChatGPT, Claude, Perplexity and Google are let in, whether the page is marked `noindex` or `nosnippet`, how much of it can be read without JavaScript, whether it names you and covers the question, whether it links its sources, and how old its newest date is. To check a page before it is live, add `--file dist/crm.html`.

It asks no AI and costs nothing. It cannot see a firewall that turns crawlers away, so check your host's bot settings too. Only a finding under "In the way" is known to keep a page out. The rest is good practice, and no AI company has said how much each one counts.

When the page goes live, say so. After the next run, compare:

```sh
./visibility live https://acme.com/crm --question "Which CRM is best for a small law firm?"
./visibility ask --yes
./visibility progress
```

Answers from before the page went live are set beside the answers since, for the same question and the same models. Fisher's exact test says whether the change is more than luck. Your other questions are shown over the same time, because the models and the web change too.

## How a recommendation is detected

Fixed rules read each answer. No model decides. For every match the tool stores the exact text, where it is, how it was found, and which rule judged it, and shows all of that beside the answer.

**Finding a name.** It looks for the name, the aliases you list, and the company's domain written as text. A name must stand alone, so "Acme" is not found inside "Acmeville". The longest name wins. Phrases under `notNames` are somebody else: list "Apple Bank" and it stops counting for Apple. A link to your site counts as a source, not as naming you.

**Names that are also words.** Apple, Notion and Coda need more proof than the word itself, such as the company's domain or one of your `context` words nearby. The tool knows many such words. Set `alsoAWord` to true or false to decide for yourself. A match without proof is shown, underlined, and not counted.

**Recommended or only named.** A company is recommended when the answer puts it forward: as an entry in a list, a heading, a row in a table of options, after a label such as "Best for small teams", or in a sentence with a recommending word. It is only named when it comes up another way, and a warning such as "avoid Acme" counts as named. The first place it is put forward sets its order.

**When the rules are wrong.** They will be, sometimes. Open the answer, choose "Correct this", and the numbers follow. Corrections are kept apart from the rules' own result, can be undone, and survive every re-read.

**When you change your list.** Add a competitor or an alias and every stored answer is read again. That costs nothing.

**A second opinion.** Turn on `modelCheck` and a model also reads each answer. It never changes a number. It marks answers where it disagrees with the rules, so you know where to look. It costs one more call per answer.

## What it cannot tell you

- **It is not the consumer apps.** The APIs can answer differently from ChatGPT, Claude, Gemini and Perplexity as people use them, which add their own instructions, memory, location and search.
- **Small samples swing.** The same question gets different answers. Each percentage comes with its count and a 95% range (Wilson): where it would likely land if you asked the same questions again. With 10 answers and 5 hits, that range is 24 to 76%.
- **Close is not a win.** It says a competitor is ahead only when an exact test (McNemar, corrected for how many competitors you track) finds the gap is more than luck. Otherwise it says "too close to call" or "too few answers to say".
- **It covers only your questions.** The results say nothing about questions you did not ask, or how often customers ask them. They are not traffic, sales or market share.

## What each provider allows

We read these terms on December 21, 2026. This is our reading, not legal advice. Read them yourself before you share results.

- **Google.** The [Gemini API terms](https://aistudio.google.com/docs/terms) do not allow storing or analyzing answers grounded in Google Search, beyond a few narrow uses. This tool stores and analyses everything, so it asks Gemini without Google Search and refuses a config that turns it on. Gemini answers from what the model already knows and cites no sources. On Google's free tier, Google may use what you send, and people may review it. The paid tier does not work that way.
- **Perplexity.** The [API terms](https://www.perplexity.ai/hub/legal/perplexity-api-terms-of-service) allow showing its answers only inside your own application. Keep them in this app: do not publish them or paste them into a public report. The terms also let Perplexity turn off keys for apps it sees as competing with it.
- **OpenAI and Anthropic.** Both ask that cited sources stay visible as links wherever you show a searched answer. The app does that. `store` is set to false for OpenAI, Google and Perplexity, so they are asked not to keep the exchange for later use through the API.

`./visibility report` prints numbers and site names and leaves the answer text out.

## What it costs

Nothing is sent until you add `--yes`. Before that, `ask` prints the number of calls and an estimate from [`prices.json`](prices.json), which carries the date it was checked and a link for each price.

One answer, with our guess at typical use on December 21, 2026:

| Engine | Input | Output | Searches | One answer |
|---|---|---|---|---|
| ChatGPT, `gpt-6.2-sol` | 15,000 x $2 / 1M | 1,500 x $10 / 1M | 2 x $0.01 | $0.0650 |
| Claude, `claude-sonnet-5-6` | 25,000 x $2 / 1M | 1,800 x $10 / 1M | 2 x $0.01 | $0.0880 |
| Gemini, `gemini-3.8-flash` | 50 x $0.75 / 1M | 2,500 x $3.75 / 1M | none | $0.0094 |
| Perplexity, `perplexity/sonar` | 6,000 x $0.25 / 1M | 700 x $2.50 / 1M | 1 x $0.0025 | $0.0057 |

So 20 questions, 3 samples each, is 60 answers an engine, 240 in all, for about $10.09. The default cap is $5, so a run that size needs `--max-spend 12`. Gemini's price doubles on January 1, 2027, and `prices.json` already has both rows. The token counts are guesses. After five answers from a model, the estimate uses your own average.

**The cap.** Before each call, the most it could cost is held back from the cap, and the call is sent only if it fits. A call that times out may still be billed, so it counts at its highest price. The one way past the cap is a call that reads more input than `mostInput` in `prices.json` allows for. Set a limit in each provider's own console as well.

**Other limits.** `maxCalls` counts retries. By default an answer gets two extra tries at most, and each call has a timeout. An engine is dropped after a rejected key or three failed answers in a row. Ctrl+C lets the calls in flight finish and keeps what came back.

## Keys and safety

- Keys are read from the environment. They are never written to the database, printed or sent to the browser, and they are cut out of error messages.
- The web app listens on this machine only. It has no login, so think before you use `--host`.
- The web app never calls a provider, so opening a page cannot spend money. All it can change is a correction.
- Model output is untrusted. It is escaped, only web links are clickable, and the pages run no scripts.
- Everything is in one SQLite file, `data/visibility.db`. Copy it to back it up. Delete it to start again.

## Add a provider

1. Write `src/engines/<name>.ts`. It has two functions: `request`, which builds the call, and `parse`, which turns the reply into text, sources and token counts. Copy the closest of the four.
2. Add its id to `ENGINE_IDS` and its defaults in `src/config.ts`, and add it to `src/engines/index.ts`.
3. Add its price, typical use and most input to `prices.json`.
4. Add its logo as `web/logos/<id>.svg`, and a line for it beside the others in `web/style.css`.
5. Put a reply in `test/fixtures` and add it to `test/engines.test.ts`.

Read the provider's terms first. Some do not allow storing answers.

## The demo

`demo/legal-ai.json` is a copy of what Rank.ai publishes about 12 legal AI companies: 16 questions put to three models, one answer each, published October 8, 2026. It has the questions, which companies each answer named, and the pages it cited. It does not have the answer text, who was recommended, or the order, because those are not public. The demo counts "named" instead, and says so on every page. Those answers came from older models through a gateway with one shared web search, not through the APIs above. `npm run demo:fetch` rebuilds the file.

## Working on it

```sh
npm install        # TypeScript and Node's types, for checking only
npm test
npm run typecheck
```

The gateway route has been run for real: on December 22, 2026 it asked ChatGPT, Claude and Gemini four questions twice each. All 24 answers came back, for $1.13. The four direct adapters are tested against replies written by hand from each provider's documentation and have not been run with a direct key yet. ChatGPT and Claude use the same code to read a reply on both routes. If a direct key gives you trouble, please [open an issue](https://github.com/rank-ai/open-visibility/issues).

Other open source tools do this job too, including Elmo, Limelit and Ansvisor. Try them and use the one that fits.

## License

MIT. See [`LICENSE`](LICENSE).

The font, Inter, is under the SIL Open Font License. See `web/fonts/OFL.txt`. The logos in `web/logos` are drawn by Lobe Icons (MIT). See `web/logos/LICENSE.txt`. They are trademarks of their owners.
