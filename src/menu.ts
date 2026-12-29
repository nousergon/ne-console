/**
 * The menu: the approved pages, in a fixed order. Each is a page the shell builds from its records. A new page is
 * a decision, so it is a line here, not a row in a table.
 */

export type Item = { slug: string; title: string; group: 'Products' | 'Organisation' | '' };
export type Menu = { items: Item[] };

export const MENU: Menu = {
  items: [
    { slug: 'home', title: 'Home', group: '' },
    { slug: 'crucible', title: 'Crucible', group: 'Products' },
    { slug: 'data', title: 'Data', group: 'Products' },
    { slug: 'shipru', title: 'Shipru', group: 'Products' },
    // Goes when Praxis retires, with src/praxis.ts.
    { slug: 'praxis', title: 'Praxis', group: 'Products' },
    { slug: 'gen', title: 'Gen', group: 'Products' },
    { slug: 'router', title: 'Router', group: 'Products' },
    // Temporary, for the week the two run side by side; deleted with src/compare.ts once it is decided.
    { slug: 'compare', title: 'Shipru vs Praxis', group: 'Products' },
    { slug: 'plan', title: 'Plan', group: 'Organisation' },
    { slug: 'work', title: 'Work', group: 'Organisation' },
    { slug: 'delivery', title: 'Delivery', group: 'Organisation' },
    { slug: 'costs', title: 'Costs', group: 'Organisation' },
    { slug: 'platform', title: 'Platform', group: 'Organisation' },
    { slug: 'media', title: 'Media', group: 'Organisation' },
    { slug: 'wiki', title: 'Wiki', group: 'Organisation' },
  ],
};
