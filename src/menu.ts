/**
 * The menu: the ten pages Brian approved (strategy decision 0020), in a fixed order. A page the shell builds itself
 * has no path; the others show a Grafana dashboard at `path`. A new page is a decision, so it is a line here, not a
 * row in a table.
 */

export type Item = { slug: string; title: string; group: 'Products' | 'Organisation' | ''; path: string };
export type Menu = { items: Item[]; problems: string[] };

export const MENU: Menu = {
  items: [
    { slug: 'home', title: 'Home', group: '', path: '' },
    { slug: 'crucible', title: 'Crucible', group: 'Products', path: '' },
    { slug: 'data', title: 'Data', group: 'Products', path: '/d/product?var-product=Data' },
    { slug: 'praxis', title: 'Praxis', group: 'Products', path: '/d/product?var-product=Praxis' },
    { slug: 'gen', title: 'Gen', group: 'Products', path: '/d/product?var-product=Gen' },
    { slug: 'router', title: 'Router', group: 'Products', path: '/d/product?var-product=Router' },
    { slug: 'delivery', title: 'Delivery', group: 'Organisation', path: '/d/code-size' },
    { slug: 'costs', title: 'Costs', group: 'Organisation', path: '/d/costs' },
    { slug: 'platform', title: 'Platform', group: 'Organisation', path: '' },
    { slug: 'media', title: 'Media', group: 'Organisation', path: '' },
  ],
  problems: [],
};
