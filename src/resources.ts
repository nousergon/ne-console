/**
 * Resources: for each thing the fleet can run out of, its capacity, its use, what is left and whether it is near the
 * limit. It reads the records other pages already read (the units scan and size check, the plan meters, the Actions
 * meter, Shipru's report) and the server's own memory and CPU (live.ts); each figure says the time of its reading.
 */
import { type Signal, type Tile, type Tone, table, top } from './blocks.ts';
import { actionsToday } from './costs.ts';
import { FRESH_MS, type Live } from './live.ts';
import { type Read as Box, disk, scan } from './platform.ts';
import { clock, clockSecond, instant, type Json, list, num, object } from './record.ts';
import { type Meters, weekly } from './usage.ts';

/** From this share used a resource is near its limit; from the second it is at it. */
export const NEAR = 80;
export const AT = 95;
const WEEK_MS = 7 * 86_400_000;
/** Shipru reads its GitHub limit from every answer; a reading older than this says nothing about now. */
const LIMIT_MAX_MS = 30 * 60_000;

/** `live` is the server's own reading (src/live.ts), used only while younger than FRESH_MS; else the units record. */
export type Read = { box: Box; meters: Meters; minutes: Json; shipru: Json; live?: Live | undefined };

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
const mib = (bytes: number): string => `${Math.round(bytes / 1_048_576)} MiB`;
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

/** Which server figures are live and which come from the record, as the rows show them. */
function said_(memory: boolean, cpu: boolean): string {
  const from = (live: boolean) =>
    live
      ? 'read from the server itself, at most every 5 s, each to the second it was read'
      : 'from the units record, written every 15 minutes';
  return memory === cpu
    ? `Server memory and CPU are ${from(memory)}.`
    : `Server memory is ${from(memory)}; server CPU is ${from(cpu)}.`;
}

export function page(found: Read, now: Date): string {
  const units = scan(found.box, now);
  const live = found.live && now.getTime() - found.live.at < FRESH_MS ? found.live : undefined;
  const recorded = units.known ? object(found.box.host) : {};
  // Live figures replace the record's one by one: a figure the kernel files did not give stays the record's.
  // Memory is live only when the kernel gave the total, what is free and the services' own counters together.
  // Memory is live only when every service's counter was read too: a partial live sum would replace a whole record.
  const liveMemory =
    live?.memTotal !== undefined &&
    live.memAvailable !== undefined &&
    live.units.length > 0 &&
    live.units.every((one) => one.memory !== undefined);
  const host: Json = {
    ...recorded,
    // The live CPU count goes with the live CPU figure only: the record's load is divided by the record's own count.
    ...(live?.cpuPct !== undefined && live.cpus !== undefined ? { vcpus: live.cpus } : {}),
    ...(liveMemory ? { mem_total_bytes: live?.memTotal, mem_available_bytes: live?.memAvailable } : {}),
  };
  const scannedAt = found.box.unitsAt && units.known ? clock(new Date(found.box.unitsAt)) : 'not known';
  // A live figure carries the second it was read, so however long the page stays open, it never claims to be newer.
  const liveAt = live ? clockSecond(new Date(live.at)) : '';
  const scanned = liveMemory ? liveAt : scannedAt;
  const held = liveMemory
    ? (live?.units ?? []).map((one) => one.memory)
    : units.services.map((row) => num(row.memory_current_bytes));
  const heldKnown = (liveMemory || units.known) && held.some((one) => one !== undefined);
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
          : units.known || liveMemory
            ? 'the scan does not give the total yet'
            : undefined,
        heldKnown ? heldGap : undefined,
      ]
        .filter(Boolean)
        .join('; ') || undefined,
  };
  const vcpus = num(host.vcpus);
  const load = num(host.load_1m);
  const liveCpu = live?.cpuPct !== undefined && vcpus ? live.cpuPct : undefined;
  const cpu: Row =
    liveCpu !== undefined && vcpus
      ? {
          name: 'Server CPU',
          capacity: `${vcpus} vCPUs`,
          used: share(liveCpu),
          left: `${Math.max(0, vcpus * (1 - liveCpu / 100)).toFixed(2)} vCPUs`,
          at: liveAt,
          pct: liveCpu,
          note: `busy over the last ${Math.round((live?.span ?? 0) / 1000)} s`,
        }
      : {
          name: 'Server CPU',
          capacity: vcpus === undefined ? 'not known' : `${vcpus} vCPUs`,
          used:
            load === undefined
              ? '–'
              : vcpus
                ? `${share((100 * load) / vcpus)} (load ${load.toFixed(2)})`
                : `load ${load.toFixed(2)}`,
          left: vcpus === undefined || load === undefined ? '–' : `${Math.max(0, vcpus - load).toFixed(2)} vCPUs`,
          at: scannedAt,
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
      note:
        liveCpu === undefined
          ? `load over the last minute on all vCPUs; read ${scannedAt}`
          : `${cpu.note}; read ${liveAt}`,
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
    `<p class="note">${said_(liveMemory, liveCpu !== undefined)}</p>`,
    table(
      ['Resource', 'Capacity', 'Used', 'Left', 'Read', 'Sign', 'Note'],
      rows.map((row) => ({
        cells: [row.name, row.capacity, row.used, row.left, row.at, words(row), row.note ?? ''],
        tone: ROW[sign(row)],
      })),
      'No resource could be read.',
    ),
  ].join('');
}
