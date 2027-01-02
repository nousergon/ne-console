# ne-console

The operations console: one menu over twelve pages. Each page opens with a verdict in words, then a few numbers with their target and their change, charts, and what is wrong by name; the parts that are fine are counted. A small TypeScript shell builds every page from records in S3 that the checks and jobs publish. It reads nothing else and writes only Morning Signal's model (`/own/morning-signal/model`) and Shipru's settings (`/own/shipru/switches`), each from a form that checks who is signed in.

## How a page gets its data

Each page module reads the records it needs, such as a check's `latest.json` and `rows.json`, the cost ledger's table or the trading records. A record that is missing or unreadable, or older than its `valid_until`, twice its `cadence_minutes` or the age its page allows, is not used at all: a page reads it through `record.ts` `fresh()`, which hands back an empty record and the reason, so its numbers show as not known and the verdict as unknown, never the last good answer. `test/unknown.test.ts` renders every page from a store that can't be read and from one whose records are weeks old, and fails if any page then reads green or all clear. Reads are shared for 30 seconds, and for 15 minutes on pages that list many objects.

The component rows on Home and at the foot of each page come from `nousergon_lib.console_metrics`, which writes one row per registered component with the page it belongs to.

`grafana/` holds Grafana dashboards over the Postgres console views that `nousergon_lib.console_metrics` fills. No page links to them any more.

## What is here

| Path          | What it is                                                   |
| ------------- | ------------------------------------------------------------ |
| `src/`        | The shell: one module per page; see `ARCHITECTURE.md`        |
| `grafana/`    | Grafana's settings, its read-only data source and dashboards |
| `ne_console/` | The release wheel                                            |

## Running it

The shell runs with `node src/main.ts` in development, behind a sign-in proxy. Every address, name and credential comes from the host's environment; the deployment's own values live in its private configuration.

| Variable                                               | What it is                                                                         |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| `CONSOLE_SHELL_PORT`, `CONSOLE_BASE_PATH` (optional)   | where the shell listens, and the path it is served under, such as `/next`          |
| `CONSOLE_RECORDS_BUCKET`, `CONSOLE_RECORDS_REGION`     | the bucket the records are read from                                               |
| `CONSOLE_TRADING_BUCKET`                               | the bucket the trading records are read from                                       |
| `CONSOLE_NOW_SHIPRU`                                   | Shipru's record, for Home, Shipru, Work and Delivery                               |
| `CONSOLE_SHIPRU_SWITCHES` (optional)                   | folder for Shipru's chosen settings, readable by owner and group only              |
| `CONSOLE_ACCESS_TEAM`, `CONSOLE_ACCESS_AUD` (optional) | the sign-in proxy's host and the application it signs in for; both forms need them |
| `CONSOLE_ORIGIN` (optional)                            | the address the forms are sent from, without a path or a final slash               |
| `CONSOLE_WRITERS` (optional)                           | who may send a form: emails with commas between them, in any case                  |
| `CONSOLE_ACTIONS_CHECK`, `CONSOLE_COMPONENTS_CHECK`    | the asks and component checks                                                      |
| `CONSOLE_DRILLS` (optional)                            | what the keys of the daily drills start with, in the records bucket                |
| `CONSOLE_NAME_LIMIT_PCT` (optional)                    | the deployment's single-name limit, shown on Crucible                              |

Run `npm run check` before pushing.

## Releases

Every commit on `main` is a release. CI compiles the shell (`npm run build`), builds the `ne-console` wheel and its hash lock, installs the lock hash-checked, starts the installed shell and the Grafana pinned in `grafana/grafana.lock`, and keeps the files. `release.yml` then publishes them as an immutable GitHub release, `v<version>`, through `nousergon_lib.release_channel`, and checks the newest release daily. Asset names are in `[tool.nousergon-release]` in `pyproject.toml`.

A host installs a release with `nousergon_lib.host_deploy` and runs the shell with `node <release>/venv/lib/python3.12/site-packages/ne_console/shell/main.js`. Grafana's settings, provisioning and dashboards are beside it, in `ne_console/grafana/`.

## License

AGPL-3.0-only.
