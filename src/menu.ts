/**
 * The menu: the approved pages, in a fixed order. Each is a page the shell builds from its records. A new page is
 * a decision, so it is a line here, not a row in a table.
 */

import { AGENTS } from './gen.ts';

export type Item = { slug: string; title: string; group: 'Products' | 'Organisation' | '' };
export type Menu = { items: Item[] };

export const MENU: Menu = {
  items: [
    { slug: 'home', title: 'Home', group: '' },
    { slug: 'crucible', title: 'Crucible', group: 'Products' },
    { slug: 'data', title: 'Data', group: 'Products' },
    { slug: 'shipru', title: 'Shipru', group: 'Products' },
    ...AGENTS.map(({ slug, title }): Item => ({ slug, title, group: 'Products' })),
    { slug: 'router', title: 'Router', group: 'Products' },
    { slug: 'morning-signal', title: 'Morning Signal', group: 'Products' },
    { slug: 'priorities', title: 'Priorities', group: 'Organisation' },
    { slug: 'sprints', title: 'Sprints', group: 'Organisation' },
    { slug: 'plan', title: 'Plan', group: 'Organisation' },
    { slug: 'work', title: 'Work', group: 'Organisation' },
    { slug: 'delivery', title: 'Delivery', group: 'Organisation' },
    { slug: 'back-office', title: 'Back office', group: 'Organisation' },
    { slug: 'models', title: 'Models', group: 'Organisation' },
    { slug: 'costs', title: 'Costs', group: 'Organisation' },
    { slug: 'platform', title: 'Platform', group: 'Organisation' },
    { slug: 'resources', title: 'Resources', group: 'Organisation' },
    { slug: 'wiki', title: 'Wiki', group: 'Organisation' },
    { slug: 'media', title: 'Media', group: 'Organisation' },
  ],
};
