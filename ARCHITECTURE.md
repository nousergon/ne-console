# Architecture

One row per module. A new module adds its row.

| Module                    | The one thing it owns                                                                                                                                            |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/live.ts`             | The server's memory and CPU as a whole, read from /proc at most every 5 s, paused for an hour after a slow reading                                               |
| `src/main.ts`             | Route and refresh pages, keep unchanged Back office rows, share reads for 30 s (15 min if slow), log one JSON line per key step                                  |
| `src/access.ts`           | Verify the Cloudflare Access assertion, writer allowlist and request origin for the Morning Signal and Shipru forms                                              |
| `src/menu.ts`             | The approved pages, in order                                                                                                                                     |
| `src/page.ts`             | Render one page: the menu beside the page's content, and the shared style                                                                                        |
| `src/text.ts`             | A page as plain text (colours in words, tables as rows, and literal preformatted text) for readers who cannot open the console                                   |
| `src/blocks.ts`           | The parts every page is built from: verdict line, number tiles, tables, check table, number formats                                                              |
| `src/chart.ts`            | An inline SVG line chart with dated marks                                                                                                                        |
| `src/home.ts`             | Home: the verdict, six numbers, queue, overnight, runners and one row per page                                                                                   |
| `src/actions.ts`          | Home's waiting count and table from the ordered queue of merges and asks or the legacy open-asks record                                                          |
| `src/now.ts`              | Home's working-now table: each runner's Working, Idle, Not responding or Unknown line                                                                            |
| `src/overnight.ts`        | Home's overnight block: faults opened since 7 PM PT and merges by repository                                                                                     |
| `src/usage.ts`            | Home's weekly model limits used, from each subscription meter's record                                                                                           |
| `src/products.ts`         | Component rows by page: Home's one row per page, and each page's own components                                                                                  |
| `src/crucible.ts`         | Crucible: the latest trading day, returns against benchmarks, models in use, holdings, orders, broker checks                                                     |
| `src/rebuild.ts`          | The Crucible page's section on the new Crucible: evening days alike with today's engine, and its own book                                                        |
| `src/data.ts`             | Data: feeds that ran when due, a 14-day feed grid and board progress                                                                                             |
| `src/shipru.ts`           | Shipru: landed, held now, stopped with each next step, its work in flight and which model solves most                                                            |
| `src/switches.ts`         | Shipru: settings in force and defaults; check its form and write `shipru.json` in the folder `CONSOLE_SHIPRU_SWITCHES` names                                     |
| `src/sizes.ts`            | Shipru: freshness of the share and levels records, issues written and landed by size in the last 7 days                                                          |
| `src/steps.ts`            | Shipru: time per step and share of total time for issues landed in the last 7 days                                                                               |
| `src/finished.ts`         | Models: issues ended and landed, known cost and cost per landed change over the last 7 days, by writer                                                           |
| `src/writers.ts`          | Models: first reviews passed for Shipru's own changes over the last 7 days, by writer and size                                                                   |
| `src/reviewers.ts`        | Models: what each reviewer refused of Shipru's own changes over the last 7 days, first and later reviews apart                                                   |
| `src/pairs.ts`            | Shipru: which writer and reviewer pairs its reviews refuse most, summed before dividing, own and threads apart                                                   |
| `src/notes.ts`            | Shipru: what reviews note without refusing, counted by repository and rubric point, with the newest notes                                                        |
| `src/gen.ts`              | Slack agents: answering, conversation tests on the newest build, release, backup and calls                                                                       |
| `src/leads.ts`            | Gen's last 24 hours of lead runs, by track and newest first                                                                                                      |
| `src/router.ts`           | Router: model calls by kind of work, latency, spend and routes that cannot be used                                                                               |
| `src/morningsignal.ts`    | Morning Signal: the current model, router choices and the last 14 Pacific days of decisions and published episodes                                               |
| `src/callers.ts`          | Models: calls, tokens and spend by caller and model over the last seven complete usage days                                                                      |
| `src/priorities.ts`       | Priorities: open tracks with goal and top priorities; this week's 3 to 5 focus tracks with their issues and score                                                |
| `src/sprints.ts`          | Sprints: weekly plans and results by track, priorities, retrospectives and ad hoc issues from the ledger                                                         |
| `src/plan.ts`             | Plan: each track's items done, in progress and next, and the week's plan score by track, from the ledger                                                         |
| `src/cycle.ts`            | The week's plans from the ledger's cycle record, read strictly once: any row its contract does not allow makes the record not known                              |
| `src/work.ts`             | Work: a read-only board of issues by step, from the ledger and Shipru, with selectable track boxes and Gen lead states; Shipru's slice                           |
| `src/path.ts`             | One item's path from its Work card: its ledger moves and Shipru runs, from the ledger's paths and Shipru's record                                                |
| `src/delivery.ts`         | Delivery: open plan items, items landed and lines of code                                                                                                        |
| `src/backoffice.ts`       | Back office: waiting proposals, recent decisions and HTML forms posting to the existing writer at `/back-office/decide`                                          |
| `src/models.ts`           | Models: Neo's advice from the wiki; calls, tokens and spend of each model over the last seven complete usage days                                                |
| `src/costs.ts`            | Costs: month against budget, lines over, closed months and their largest lines, subscription weeks used and paid CI minutes                                      |
| `src/platform.ts`         | Platform: failed units, the busiest services, alert delivery and the box's checks                                                                                |
| `src/resources.ts`        | Resources: each resource's capacity, use, what is left and a near-the-limit sign                                                                                 |
| `src/changes.ts`          | The console's change log on Platform: the newest merges, written from git history by `npm run build`                                                             |
| `src/faults.ts`           | Open faults by treatment and age, from the alert catalog load and its verdict; shown on Platform                                                                 |
| `src/wiki.ts`             | Shared and per-agent wiki views from one hourly S3 snapshot; freshness and literal Markdown                                                                      |
| `src/media.ts`            | Media: the daily drills until they are ticked reviewed (ticks in the file `CONSOLE_DRILL_TICKS` names), and the week's five readings and five videos or podcasts |
| `src/file.ts`             | Write a JSON file whole: a draft in the same folder, renamed over the old one                                                                                    |
| `src/markdown.ts`         | Markdown as HTML: headings, paragraphs, lists, code blocks and links; everything else as it was written                                                          |
| `src/record.ts`           | Read one check's record in S3 (verdict and rows), read a JSON file or record, say when it can't be trusted, and read JSON loosely                                |
| `src/s3.ts`               | Sign S3 list, folder list, get and put requests with the instance's credentials                                                                                  |
| `grafana/`                | Grafana's settings, data source and dashboards over the Postgres console views; no page links to it any more                                                     |
| `ne_console/`             | The release wheel: the compiled shell in `shell/` and the `grafana/` folder, and `figures.json`, no Python code                                                  |
| `ne_console/figures.json` | Each tile's source of truth for the daily figures check: a script (SQL over the records) or a judgement with its reason                                          |
