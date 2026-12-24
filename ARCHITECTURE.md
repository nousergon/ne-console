# Architecture

One row per module. A new module adds its row.

| Module            | The one thing it owns                                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `src/main.ts`     | Serve the shell and its own Home page, pass the viewer's identity header to Grafana, and log one JSON line per key step |
| `src/menu.ts`     | Build the menu from Grafana: Home, one item per product in the component table, and dashboards tagged `org`             |
| `src/page.ts`     | Render one page: the menu beside the chosen Grafana dashboard in a frame                                                |
| `src/actions.ts`  | Home's asks waiting on the operator, from the open-asks check's record                                                  |
| `src/products.ts` | Home's one row per product: its components ok, needing someone or not known, from the console-metrics check's record    |
| `src/record.ts`   | Read one check's record in S3 (verdict and rows) and say when it can't be trusted                                       |
| `src/now.ts`      | Home's working-now table: each runner's Working, Idle, Not responding or Unknown line, read from its own records in S3  |
| `src/s3.ts`       | Read S3 with the instance's own credentials: signed list and get, nothing else                                          |
| `grafana/`        | Grafana's settings, its one data source and every dashboard, provisioned from files only                                |
| `ne_console/`     | The release wheel: the compiled shell in `shell/` and the `grafana/` folder, no Python code                             |
