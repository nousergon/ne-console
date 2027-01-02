/**
 * Resources: for each thing the fleet can run out of, its capacity, its use, what is left and whether it is near the
 * limit. Its rows read the records other pages already read (the units scan and size check, the plan meters, the
 * Actions meter, Shipru's report); a second table reads the server itself (live.ts). Each figure gives its read time.
 */
import { heading, type Signal, type Tile, type Tone, table, top } from './blocks.ts';
import { actionsToday } from './costs.ts';
import { FRESH_MS, type Live } from './live.ts';
import { appDay } from './models.ts';
import { html } from './page.ts';
import { type Read as Box, disk, scan } from './platform.ts';
import { clock, clockSecond, fresh, instant, type Json, list, num, object, text } from './record.ts';
import type { Read as Usage } from './router.ts';
import { inHand, latestTries, SHIPRU_MAX_MS } from './shipru.ts';
import { read as switchesIn } from './switches.ts';
import { type Meters, weekly } from './usage.ts';

/** From this share used a resource is near its limit; from the second it is at it. */
export const NEAR = 80;
export const AT = 95;
const WEEK_MS = 7 * 86_400_000;
/** Shipru reads its GitHub limit from every answer; a reading older than this says nothing about now. */
const LIMIT_MAX_MS = 30 * 60_000;

/** `live` is the server's own reading (live.ts): shown beside the record's rows, never in place of them. */
export type Read = {
  box: Box;
  meters: Meters;
  minutes: Json;
  shipru: Json;
  live?: Live | undefined;
  /** The router's usage table, judged by the Models page's rules (models.ts appDay). */
  usage?: Usage | undefined;
  /** `Name=token;…` (CONSOLE_RESOURCE_OWNERS): who owns which services and which router app. */
  owners?: string | undefined;
};
/** An owner holding more than this share of the server's memory stands out. */
export const OWNER_MEMORY_PCT = 50;

type Row = {
  name: string;
  capacity: string;
  used: string;
  left: string;
  at: string;
  pct?: number | undefined;
  /** Below the share but heading past the limit before it resets (a plan's pace, Actions' projection). */
  heading?: boolean;
  note?: string | undefined;
  /** A resource judged elsewhere (the disk, by its alarms): no sign here, so the two can never disagree. */
  elsewhere?: string;
};

type Sign = 'at' | 'near' | 'room' | 'not known' | 'elsewhere';
/** The sign: at or near the limit, room below it, not known without a figure. */
export function sign(row: Pick<Row, 'pct' | 'heading' | 'elsewhere'>): Sign {
  if (row.elsewhere) return 'elsewhere';
  if (row.pct === undefined) return 'not known';
  return row.pct >= AT ? 'at' : row.pct >= NEAR || row.heading ? 'near' : 'room';
}
/** Near is said in words; only at the limit, or not known, colours the verdict. */
const TONE: Record<Sign, Tone> = {
  at: 'bad',
  near: 'plain',
  room: 'plain',
  'not known': 'unknown',
  elsewhere: 'plain',
};
/** A row's colour: amber also for near, so it stands out in the table. */
const ROW: Record<Sign, Tone> = {
  at: 'bad',
  near: 'unknown',
  room: 'plain',
  'not known': 'unknown',
  elsewhere: 'plain',
};
const SAID: Record<Exclude<Sign, 'elsewhere'>, string> = {
  at: 'At the limit',
  near: 'Near the limit',
  room: 'Room',
  'not known': 'Not known',
};
const words = (row: Row): string => row.elsewhere ?? SAID[sign(row) as Exclude<Sign, 'elsewhere'>];

const gib = (bytes: number): string => `${(bytes / 1_073_741_824).toFixed(1)} GiB`;
const mib = (bytes: number): string => `${Math.round(bytes / 1_048_576).toLocaleString('en-US')} MiB`;
const share = (pct: number): string => `${Math.round(pct)}%`;

/** A plan's week: used, and on pace for how much by its reset, which is what decides whether it runs out first. */
export function plan(name: string, found: Json, now: Date): Row {
  const week = weekly(found, now, name);
  // A reading from before its week's reset belongs to the week that ended, not to this one.
  const ended = week.resets !== undefined && week.resets.getTime() <= now.getTime();
  if (week.used === undefined || week.resets === undefined || ended)
    return {
      name: `${name} plan, this week`,
      capacity: '100%',
      used: '–',
      left: '–',
      at: 'not known',
      note: ended ? `the week reset ${clock(week.resets as Date)}, after the last reading` : week.problem,
    };
  const at = instant(object(found.meter).observed_at);
  // The pace is used ÷ share of the week gone when it was read: at that rate, what the week reaches by its reset. It
  // is measured at the reading, so the same reading gives the same pace however late the page is viewed.
  const gone = at === undefined ? 0 : Math.min(1, Math.max(0, 1 - (week.resets.getTime() - at) / WEEK_MS));
  const pace = gone > 0 ? week.used / gone : undefined;
  return {
    name: `${name} plan, this week`,
    capacity: '100%',
    used: share(week.used),
    left: share(100 - week.used),
    at: at === undefined ? 'not known' : clock(new Date(at)),
    pct: week.used,
    heading: pace !== undefined && pace >= 100,
    note: `resets ${clock(week.resets)}${pace === undefined ? '' : `; on pace for ${share(pace)} by then`}`,
  };
}

/** Shipru's GitHub token: the limit GitHub states with every answer, and what is left of it. */
export function githubLimit(report: Json, now: Date): Row {
  const row = list(report.rows).find((one) => one.table === 'github_limit') ?? {};
  const limit = num(row.limit);
  const remaining = num(row.remaining);
  const read = instant(row.read_at);
  const resets = instant(row.resets);
  const name = "Shipru's GitHub limit, this hour";
  if (limit === undefined || remaining === undefined || read === undefined || now.getTime() - read > LIMIT_MAX_MS)
    return { name, capacity: '–', used: '–', left: '–', at: 'not known', note: 'Shipru does not report it yet' };
  // After the hour resets, the last reading counts the hour that ended.
  if (resets !== undefined && resets <= now.getTime())
    return {
      name,
      capacity: limit.toLocaleString('en-US'),
      used: '–',
      left: '–',
      at: 'not known',
      note: `the hour reset ${clock(new Date(resets))}, after the last reading`,
    };
  return {
    name,
    capacity: limit.toLocaleString('en-US'),
    used: (limit - remaining).toLocaleString('en-US'),
    left: remaining.toLocaleString('en-US'),
    at: clock(new Date(read)),
    pct: limit > 0 ? (100 * (limit - remaining)) / limit : undefined,
    ...(resets === undefined ? {} : { note: `resets ${clock(new Date(resets))}` }),
  };
}

/**
 * The server now, from its own kernel files: memory in use and CPU busy, each with the second it was read. A reading
 * 10 s old or older when the page is written is not shown, so the figure beside it is never older than its time says.
 */
export function serverNow(live: Live | undefined, now: Date): string {
  const young = live && now.getTime() - live.at < FRESH_MS ? live : undefined;
  const title = heading('The server now');
  if (!young)
    return `${title}<p>Not known: the server has not been read in the last ${FRESH_MS / 1000} s. The rows above are the record's.</p>`;
  const at = clockSecond(new Date(young.at));
  const { memTotal, memAvailable, cpus, cpuPct, span } = young;
  const memory: Row =
    memTotal !== undefined && memAvailable !== undefined && memTotal > 0
      ? {
          name: 'Memory in use',
          capacity: gib(memTotal),
          used: gib(memTotal - memAvailable),
          left: gib(memAvailable),
          at,
          pct: (100 * (memTotal - memAvailable)) / memTotal,
        }
      : { name: 'Memory in use', capacity: 'not known', used: '–', left: '–', at, note: 'the kernel gave no total' };
  const cpu: Row =
    cpus !== undefined && cpuPct !== undefined && span !== undefined
      ? {
          name: 'CPU busy',
          capacity: `${cpus} vCPUs`,
          used: share(cpuPct),
          left: `${Math.max(0, cpus * (1 - cpuPct / 100)).toFixed(2)} vCPUs`,
          at,
          pct: cpuPct,
          note: `over the ${(span / 1000).toFixed(0)} s before`,
        }
      : {
          name: 'CPU busy',
          capacity: cpus === undefined ? 'not known' : `${cpus} vCPUs`,
          used: '–',
          left: '–',
          at,
          note: 'needs two readings under a minute apart',
        };
  return [
    title,
    `<p class="note">Read from the server's own kernel files, at most every ${FRESH_MS / 2000} s, each to the second it was read. These do not replace the rows above, which are the records'.</p>`,
    table(
      ['Resource', 'Capacity', 'Used', 'Left', 'Read', 'Sign', 'Note'],
      [memory, cpu].map((row) => ({
        cells: [row.name, row.capacity, row.used, row.left, row.at, words(row), row.note ?? ''],
        tone: ROW[sign(row)],
      })),
      'No figure.',
    ),
  ].join('');
}

type Owner = { name: string; token: string };
/** `Shipru=shipru;Gen=gen` as owners, in order; a malformed pair is left out. */
export function owners(setting: string | undefined): Owner[] {
  return (setting ?? '')
    .split(';')
    .map((pair) => pair.split('='))
    .flatMap(([name, token]) =>
      name?.trim() && token?.trim() ? [{ name: name.trim(), token: token.trim().toLowerCase() }] : [],
    );
}

export type Held = { unit: string; memory?: number | undefined; cpuPct?: number | undefined };

const UNKNOWN = { calls: 'not known', spend: 'not known' };

/** Shipru's places: the issues it has in hand, of its parallel setting in force, both read as the Shipru page reads them. */
function places(report: Json, now: Date): string {
  const read = fresh(report, now, SHIPRU_MAX_MS, 'Shipru record', { rows: 'list' });
  if (read.problem) return 'not known';
  const rows = list(read.value.rows);
  const setting = switchesIn(rows);
  if (!setting) return 'not known';
  return `${inHand(latestTries(rows.filter((row) => row.table === 'issue'))).length} of ${setting.now.parallel}`;
}

/**
 * Who uses what: each owner's running services (a service belongs to the first owner whose token is a whole word of its
 * name, so it counts once), their memory and CPU, and the router's calls and spend for the app named by the token.
 * `held` is undefined when the units scan cannot be used: then no owner's services are known, which is not "none".
 */
export function whoUses(
  found: Read,
  held: Held[] | undefined,
  memTotal: number | undefined,
  cpuSaid: string,
  now: Date,
): string {
  const named = owners(found.owners);
  if (named.length === 0)
    return `${heading('Who uses what')}<p>Not known: the console has no owners setting (CONSOLE_RESOURCE_OWNERS).</p>`;
  const groups = new Map<string, Held[]>([...named.map((one): [string, Held[]] => [one.name, []]), ['Other', []]]);
  for (const unit of held ?? []) {
    // A token matches whole words of the unit's name (split at - _ . @), so `gen` is not inside `agent`.
    const words = `-${unit.unit
      .toLowerCase()
      .replace(/\.service$/, '')
      .replace(/[_.@]/g, '-')}-`;
    const owner = named.find((one) => words.includes(`-${one.token.replace(/[_.@]/g, '-')}-`))?.name ?? 'Other';
    groups.get(owner)?.push(unit);
  }
  const usage = found.usage;
  const day = usage && appDay(usage, '', now)?.day;
  const rows = [...groups].map(([name, units]) => {
    const token = named.find((one) => one.name === name)?.token;
    const memories = units.map((one) => one.memory);
    const missing = memories.filter((one) => one === undefined).length;
    const memory = memories.reduce<number>((sum, one) => sum + (one ?? 0), 0);
    const pct = memTotal && missing < units.length ? (100 * memory) / memTotal : undefined;
    const cpus = units.map((one) => one.cpuPct);
    const cpu = !held
      ? 'not known'
      : !units.length
        ? '–'
        : cpus.every((one) => one !== undefined)
          ? share(cpus.reduce<number>((sum, one) => sum + (one ?? 0), 0))
          : 'not known';
    const used = token === undefined ? { calls: '–', spend: '–' } : ((usage && appDay(usage, token, now)) ?? UNKNOWN);
    const memoryCell = !held
      ? 'not known'
      : !units.length
        ? 'no service'
        : missing === units.length
          ? 'not known'
          : `${missing ? 'at least ' : ''}${mib(memory)}${pct === undefined ? '' : ` (${share(pct)})`}`;
    return {
      cells: [name, memoryCell, cpu, used.calls, used.spend, token === 'shipru' ? places(found.shipru, now) : ''],
      tone: (pct !== undefined && pct > OWNER_MEMORY_PCT ? 'unknown' : 'plain') as Tone,
    };
  });
  return [
    heading('Who uses what'),
    `<p class="note">Memory and CPU are each owner's running services (${html(cpuSaid)}); an owner holding over ${OWNER_MEMORY_PCT}% of the server's memory stands out. Model calls and spend are the newest day the Models page uses${day ? `, ${day}` : ', not known'}, by its rules. Places: Shipru's items in hand of its parallel setting.</p>`,
    table(['Owner', 'Memory now', 'CPU', 'Model calls', 'Model spend', 'Places'], rows, 'No owner.'),
  ].join('');
}

export function page(found: Read, now: Date): string {
  const units = scan(found.box, now);
  const host = units.known ? object(found.box.host) : {};
  const scanned = found.box.unitsAt && units.known ? clock(new Date(found.box.unitsAt)) : 'not known';
  const held = units.services.map((row) => num(row.memory_current_bytes));
  const heldKnown = units.known && held.some((one) => one !== undefined);
  const heldSum = held.reduce<number>((sum, one) => sum + (one ?? 0), 0);
  // A service without a reading makes the sum a floor: said as "at least", with how many are missing.
  const unheld = held.filter((one) => one === undefined).length;
  const heldText = `${unheld ? 'at least ' : ''}${mib(heldSum)}`;
  const heldGap = unheld ? `${unheld} of ${held.length} services give no memory reading` : undefined;
  const total = num(host.mem_total_bytes);
  const free = num(host.mem_available_bytes);
  const memory: Row = {
    name: 'Server memory',
    capacity: total === undefined ? 'not known' : gib(total),
    // What the services hold is the figure people act on; the server's own use is the note beside it.
    used: heldKnown ? `${heldText} by services` : '–',
    left: free === undefined ? '–' : gib(free),
    at: scanned,
    ...(total !== undefined && free !== undefined && total > 0 ? { pct: (100 * (total - free)) / total } : {}),
    note:
      [
        total !== undefined && free !== undefined
          ? `the server as a whole uses ${gib(total - free)}`
          : units.known
            ? 'the scan does not give the total yet'
            : undefined,
        heldKnown ? heldGap : undefined,
      ]
        .filter(Boolean)
        .join('; ') || undefined,
  };
  const vcpus = num(host.vcpus);
  const load = num(host.load_1m);
  const cpu: Row = {
    name: 'Server CPU',
    capacity: vcpus === undefined ? 'not known' : `${vcpus} vCPUs`,
    used:
      load === undefined
        ? '–'
        : vcpus
          ? `${share((100 * load) / vcpus)} (load ${load.toFixed(2)})`
          : `load ${load.toFixed(2)}`,
    left: vcpus === undefined || load === undefined ? '–' : `${Math.max(0, vcpus - load).toFixed(2)} vCPUs`,
    at: scanned,
    ...(vcpus && load !== undefined ? { pct: (100 * load) / vcpus } : {}),
    note: 'load over the last minute',
  };
  const space = disk(found.box, now);
  const diskRow: Row = {
    name: 'Server disk',
    capacity: '100%',
    used: space.pct === undefined ? '–' : share(space.pct),
    left: space.pct === undefined ? '–' : share(100 - space.pct),
    at: space.pct === undefined ? 'not known' : space.day,
    ...(space.pct === undefined ? {} : { elsewhere: 'Judged by its alarms' }),
    note: 'read once a day; a firing disk alarm is an open fault on Platform',
  };
  const plans = found.meters.map(({ name, found: one }) => plan(name, one, now));
  const actions = actionsToday(found.minutes, now);
  const generated = instant(found.minutes.generated_utc);
  // An incomplete count is a floor: what is left is then at most the difference, and the share proves only a limit
  // reached; below it the sign is not known.
  const exact = actions.minutes.complete === true;
  const floor = actions.cap && actions.used !== undefined ? (100 * actions.used) / actions.cap : undefined;
  const minutes: Row = {
    name: 'GitHub Actions minutes, today',
    capacity: actions.cap === undefined ? 'not known' : actions.cap.toLocaleString('en-US'),
    used: actions.soFar,
    left:
      actions.cap === undefined || actions.used === undefined
        ? '–'
        : `${exact ? '' : 'at most '}${Math.max(0, actions.cap - actions.used)}`,
    at: actions.problem || generated === undefined ? 'not known' : clock(new Date(generated)),
    // A complete count with no projection the reader can judge (missing, not the first hour's null) has no sign either.
    ...(floor !== undefined && ((exact && actions.judged !== undefined) || floor >= AT) ? { pct: floor } : {}),
    heading: actions.cap !== undefined && actions.judged !== undefined && actions.judged > actions.cap,
    note:
      actions.problem ??
      `${actions.headingFor}${actions.projected === undefined ? '' : ' by the end of the UTC day'}${exact ? '' : '; the count is incomplete, so the sign is not known below the limit'}`,
  };
  const rows = [memory, cpu, diskRow, ...plans, minutes, githubLimit(found.shipru, now)];
  const signals: Signal[] = rows.map((row) => [row.name, TONE[sign(row)]]);
  const near = rows
    .filter((row) => ['at', 'near'].includes(sign(row)))
    .map((row) => `${row.name} (${sign(row) === 'at' ? 'at' : 'near'} the limit)`);
  // The verdict names what can't be read too, even when a resource at its limit colours it red.
  const unread = rows.filter((row) => sign(row) === 'not known').map((row) => row.name);
  const said = [
    near.length ? `At or near a limit: ${near.join(', ')}` : 'Every resource that can be read has room',
    ...(unread.length ? [`not known: ${unread.join(', ')}`] : []),
  ].join('; ');
  const numbers: Tile[] = [
    {
      label: 'Memory held by services',
      value: heldKnown ? heldText : '–',
      note: [total === undefined ? undefined : `of ${gib(total)}`, heldKnown ? heldGap : undefined, `read ${scanned}`]
        .filter(Boolean)
        .join('; '),
      tone: heldKnown && !unheld ? 'plain' : 'unknown',
    },
    {
      label: 'Server CPU now',
      value: cpu.pct === undefined ? '–' : share(cpu.pct),
      note: `load over the last minute on all vCPUs; read ${scanned}`,
      tone: cpu.pct === undefined ? 'unknown' : 'plain',
    },
    {
      label: 'Disk used',
      value: space.pct === undefined ? '–' : `${space.pct.toFixed(1)}%`,
      // The box's own disk alarms judge the disk, and a firing one is an open fault on Platform.
      note: `on ${space.day}; the disk alarms judge it, and a firing one is an open fault on Platform`,
      tone: space.pct === undefined ? 'unknown' : 'plain',
    },
  ];
  return [
    top(`${said}.`, 'plain', numbers, { signals }),
    `<p class="note">What the fleet can run out of: each resource's capacity, its use, what is left, and a sign from ${NEAR}% used (near the limit) and ${AT}% (at it). A plan counts as near when its pace would reach the limit before it resets, and Actions minutes by today's projection. Every figure gives the time it was read.</p>`,
    table(
      ['Resource', 'Capacity', 'Used', 'Left', 'Read', 'Sign', 'Note'],
      rows.map((row) => ({
        cells: [row.name, row.capacity, row.used, row.left, row.at, words(row), row.note ?? ''],
        tone: ROW[sign(row)],
      })),
      'No resource could be read.',
    ),
    whoUses(
      found,
      units.known
        ? units.services.map((row) => ({
            unit: text(row.unit) ?? '',
            memory: num(row.memory_current_bytes),
            // Only a per-interval figure is CPU now; the since-start average says nothing about now.
            cpuPct: num(row.cpu_pct_interval),
          }))
        : undefined,
      num(host.mem_total_bytes),
      `from the units record, read ${scanned}`,
      now,
    ),
    serverNow(found.live, now),
  ].join('');
}
