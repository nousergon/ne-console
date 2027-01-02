/** One HTML page: the menu beside the page the shell built. */
import type { Item, Menu } from './menu.ts';

/** Escape text for HTML: every page builds its markup through this. */
export const html = (text: string): string => text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

/** A link that leaves the console: https only, in a new tab, and the page it opens can't reach back to this one. */
export const away = (href: string, words: string, title?: string): string =>
  /^https:\/\//.test(href)
    ? `<a href="${html(href)}" target="_blank" rel="noopener noreferrer"${title ? ` title="${html(title)}"` : ''}>${html(words)}</a>`
    : html(words);

const STYLE = `body{margin:0;font:14px system-ui,sans-serif;display:flex;height:100vh;color:#111}
nav{width:190px;padding:12px;border-right:1px solid #ddd;overflow:auto;flex:none}
nav a{display:block;padding:6px 8px;border-radius:6px;color:#111;text-decoration:none}
nav a[aria-current]{background:#e8ecff}nav h2{margin:14px 8px 4px;color:#666;font-size:11px;font-weight:600}
main{flex:1;display:flex;flex-direction:column;min-width:0}
p.problem{margin:0;background:#fde8e8;padding:6px 12px}
p.verdict{font-size:16px;padding:10px 12px;border-radius:6px;margin:0 0 12px}h2{font-size:15px;margin:20px 0 6px}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:8px;margin-bottom:12px}.tile{padding:8px 10px;border-radius:6px;display:flex;flex-direction:column}
.tile b{font-size:20px}.tile small{color:#555}.charts{display:flex;flex-wrap:wrap;gap:16px}figure{margin:0;flex:1 1 420px;max-width:680px}
figcaption{font-weight:600;margin-bottom:4px}svg{width:100%;height:auto;font-size:10px;fill:#555}.legend span{margin-right:12px;white-space:nowrap}
.legend i{display:inline-block;width:10px;height:3px;margin-right:4px;vertical-align:middle}
.marks{font-size:12px;color:#5a7a40;margin:2px 0}
section{padding:12px;overflow:auto}table{border-collapse:collapse}td,th{border-bottom:1px solid #eee;padding:4px 8px;text-align:left;vertical-align:top}p.as-of{color:#666;margin:0 0 8px}
.grid td.cell{width:14px;min-width:14px;padding:0;border:1px solid #fff;background:#eef0f3}.grid td.ran{background:#4b9b6a}.grid td.missed{background:#dc2626}.grid th{font-weight:normal;color:#666;padding:2px}.note{color:#666;font-size:.85em}
pre{white-space:pre-wrap;overflow-wrap:anywhere}
.picks{padding-left:1.4em;max-width:60em}.picks li{margin:0 0 12px}.picks p{margin:4px 0 0;color:#333}.picks small{color:#666}
.drill{margin:0 0 8px;max-width:60em}.drill small{color:#666}.drill article{padding:0 12px 8px}
.board table{table-layout:fixed;width:100%;min-width:1000px}.board td{white-space:normal}.board td>b{display:block;color:#666;font-weight:600}.card{border:1px solid #e3e5ea;border-radius:6px;padding:4px 6px;margin:4px 0}.card small{display:block;color:#555}.card.blocked{border-left:4px solid #dc2626}
.leads{display:flex;flex-wrap:wrap;gap:8px}.leads>small{align-self:center;color:#666}.lead{padding:6px 10px;border:1px solid #ddd;border-radius:6px;text-decoration:none}.lead.tinted{color:var(--edge)}.lead small{display:block}.lead[aria-checked=true]{outline:2px solid currentColor}
a[role=switch]:before{content:"☐ "}a[role=switch][aria-checked=true]:before{content:"☑ "}
.tinted{--edge:var(--day);background:color-mix(in srgb,var(--edge) 12%,white);box-shadow:inset 4px 0 var(--edge)}
@media (prefers-color-scheme:dark){.tinted{--edge:var(--night)}.tinted:not(.late){background:color-mix(in srgb,var(--edge) 16%,#171921);color:#fff}.lead.tinted:not(.late){color:var(--edge)}.tinted:not(.late) a{color:#bcdcff}.card.tinted:not(.late) small{color:#eee}}
@media (max-width:700px){table{display:block;overflow-x:auto}td{white-space:normal;min-width:4em}td:first-child{min-width:7em}body{flex-direction:column}nav{width:auto;border:0;border-bottom:1px solid #ddd;
display:flex;flex-wrap:wrap;gap:2px;padding:6px}nav h2{display:none}nav a{display:inline-block}}`;

/** Every link starts with `base`, the path the console is served under. `own` is the page's content; without it the page says it is not in the menu. */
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
  const title = current?.title ?? 'Page not in the menu';
  const body = own ?? '<p class="problem">This page is not in the menu.</p>';
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${html(title)} · Console</title><style>${STYLE}</style><nav>${nav}</nav>
<main>${body}</main></html>`;
}
