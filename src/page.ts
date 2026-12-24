/** One HTML page: the menu beside the chosen Grafana page in a frame. */
import type { Item, Menu } from './menu.ts';

/** Escape text for HTML: every page builds its markup through this. */
export const html = (text: string): string => text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

const STYLE = `body{margin:0;font:14px system-ui,sans-serif;display:flex;height:100vh;color:#111}
nav{width:190px;padding:12px;border-right:1px solid #ddd;overflow:auto;flex:none}
nav a{display:block;padding:6px 8px;border-radius:6px;color:#111;text-decoration:none}
nav a[aria-current]{background:#e8ecff}nav h2{margin:14px 8px 4px;color:#666;font-size:11px;font-weight:600}
main{flex:1;display:flex;flex-direction:column;min-width:0}iframe{border:0;flex:1;width:100%}
p.problem{margin:0;background:#fde8e8;padding:6px 12px}
p.verdict{font-size:16px;padding:10px 12px;border-radius:6px;margin:0 0 12px}h2{font-size:15px;margin:20px 0 6px}
.tiles{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px}.tile{flex:1 1 150px;padding:8px 10px;border-radius:6px;display:flex;flex-direction:column}
.tile b{font-size:20px}.tile small{color:#555}.charts{display:flex;flex-wrap:wrap;gap:16px}figure{margin:0;flex:1 1 420px;max-width:680px}
figcaption{font-weight:600;margin-bottom:4px}svg{width:100%;height:auto;font-size:10px;fill:#555}.legend span{margin-right:12px;white-space:nowrap}
.legend i{display:inline-block;width:10px;height:3px;margin-right:4px;vertical-align:middle}
section{padding:12px;overflow:auto}table{border-collapse:collapse}td,th{border-bottom:1px solid #eee;padding:4px 8px;text-align:left;vertical-align:top}p.as-of{color:#666;margin:0 0 8px}
td{white-space:nowrap}td:last-child{white-space:normal}
.grid td.cell{width:14px;min-width:14px;padding:0;border:1px solid #fff;background:#eef0f3}.grid td.ran{background:#4b9b6a}.grid th{font-weight:normal;color:#666;padding:2px}.note{color:#666;font-size:.85em}
.picks{padding-left:1.4em;max-width:60em}.picks li{margin:0 0 12px}.picks p{margin:4px 0 0;color:#333}.picks small{color:#666}
@media (max-width:700px){table{display:block;overflow-x:auto}body{flex-direction:column}nav{width:auto;border:0;border-bottom:1px solid #ddd;
display:flex;overflow-x:auto;white-space:nowrap;padding:6px}nav h2{display:none}nav a{display:inline-block}}`;

/** Every link starts with `base`, the path the console is served under. `own` is a page the shell builds itself, shown in place of a Grafana frame. Without a current item the page names what is missing beside the menu that could be read. */
export function render(menu: Menu, current: Item | undefined, base = '', own?: string): string {
  const groups = [...new Set(menu.items.map((item) => item.group))];
  const nav = groups
    .map((group) => {
      const links = menu.items
        .filter((item) => item.group === group)
        .map(
          (item) =>
            `<a href="${html(base)}/p/${html(item.slug)}"${item.slug === current?.slug ? ' aria-current="page"' : ''}>${html(item.title)}</a>`,
        )
        .join('');
      return `${group ? `<h2>${html(group)}</h2>` : ''}${links}`;
    })
    .join('');
  const problems = menu.problems.map((problem) => `<p class="problem">${html(problem)}</p>`).join('');
  const title = current?.title ?? 'Page not in the menu';
  const body =
    own !== undefined
      ? own
      : current === undefined
        ? `<p class="problem">This page is not in the menu${menu.problems.length ? ' that could be read' : ''}.</p>`
        : `<iframe src="${html(`${base}/grafana${current.path}${current.path.includes('?') ? '&' : '?'}kiosk&theme=light`)}" title="${html(title)}"></iframe>`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${html(title)} · Console</title><style>${STYLE}</style><nav>${nav}</nav>
<main>${problems}${body}</main></html>`;
}
