# ne-console

The operations console: one menu over a small number of pages. Every product has one page, built from a single template, and a few pages cover the whole organisation. The pages are [Grafana](https://grafana.com/oss/grafana/) dashboards, and this repository holds them as files. A small TypeScript shell owns the menu and shows each Grafana page inside it.

## How a page gets its data

The pages read a few shared Postgres views:

- One row per component, built from the component registry.
- The newest result of each check.
- One number per component, metric and day.

The loader that fills them is `nousergon_lib.console_metrics`. A component declares its metrics in its registry row, so a new component or product appears on its page without any page code. A component with no fresh result reads `unknown`, never healthy.

## What is here

| Path                    | What it is                                                                                                                       |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `src/`                  | The shell: the menu, built per request from Grafana, and the page around a Grafana frame                                         |
| `grafana/grafana.ini`   | Grafana's settings: sign-in by the proxy's signed header, embedding on, alerting and automatic refresh off                       |
| `grafana/provisioning/` | The one data source (read-only) and the dashboard folder                                                                         |
| `grafana/dashboards/`   | `home`, the `product` template (one page per product, chosen by the `product` variable) and the organisation pages, tagged `org` |

## Running it

Grafana reads `grafana/grafana.ini`. The shell runs with `node src/main.ts`. Both are reached through one address, behind a sign-in proxy that adds a signed `Cf-Access-Jwt-Assertion` header: `/grafana/` goes to Grafana and everything else goes to the shell. Every address, name and credential comes from the host's environment. The deployment's own values live in its private configuration.

| Variable                                                                                | Read by         |
| --------------------------------------------------------------------------------------- | --------------- |
| `CONSOLE_SHELL_PORT`, `CONSOLE_GRAFANA_INTERNAL_URL`                                    | the shell       |
| `CONSOLE_URL`, `CONSOLE_GRAFANA_PORT`, `CONSOLE_ACCESS_CERTS_URL`, `CONSOLE_ACCESS_AUD` | `grafana.ini`   |
| `CONSOLE_PG_HOST`, `CONSOLE_PG_DATABASE`, `CONSOLE_PG_USER`, `CONSOLE_PG_PASSWORD`      | the data source |

Run `npm run check` before pushing.

## License

AGPL-3.0-only.
