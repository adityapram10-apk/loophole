import { OTHER } from './parse';
import type { Analysis, Domain, Expr, Finding, Point, Rule, RuleSet } from './types';

/** Above this many distinct cases a result is reported as not checked, never as clean. */
export const MAX_CASES = 60_000;

const round = (n: number) => Math.round(n * 1e6) / 1e6;

export function holds(e: Expr, p: Point): boolean {
  switch (e.kind) {
    case 'and': return e.items.every((x) => holds(x, p));
    case 'or': return e.items.some((x) => holds(x, p));
    case 'not': return !holds(e.item, p);
    case 'enum': return e.values.includes(p[e.attr] as string) !== e.negated;
    case 'num': {
      const v = p[e.attr] as number;
      switch (e.op) {
        case '<': return v < e.value;
        case '<=': return v <= e.value;
        case '>': return v > e.value;
        case '>=': return v >= e.value;
        case '=': return v === e.value;
        case '!=': return v !== e.value;
      }
    }
  }
}

function attrsOf(e: Expr): string[] {
  if ('items' in e) return e.items.flatMap(attrsOf);
  return 'item' in e ? attrsOf(e.item) : [e.attr];
}

/**
 * A cell is a set of values that no rule can tell apart, so checking one value
 * checks them all. This is what makes the search exhaustive and not a sample.
 */
interface Cell { rep: number | string; lo: number | null; hi: number | null }

/** A round number well inside the range, so examples read like something a person would pick. */
function friendly(lo: number, hi: number | null, step: number): number {
  const top = hi ?? round(lo + Math.max(step * 2, 4 * 10 ** Math.max(0, Math.floor(Math.log10(Math.max(Math.abs(lo), 1))) - 1)));
  for (let size = 10 ** Math.ceil(Math.log10(Math.max(top - lo, step))); size >= step * 0.999; size = round(size / 10)) {
    const n = round(Math.round((lo + top) / 2 / size) * size);
    if (n > lo && n < top) return n;
  }
  return lo;
}

export function cellsOf(d: Domain): Cell[] {
  if (d.kind === 'enum') return [...d.values, ...(d.open ? [OTHER] : [])].map((v) => ({ rep: v, lo: null, hi: null }));
  const cells: Cell[] = [];
  const ts = d.thresholds.filter((t) => (d.min === null || t >= d.min) && (d.max === null || t <= d.max));
  const span = (lo: number | null, hi: number | null) => {
    if (lo !== null && hi !== null && lo > hi + d.step / 2) return;
    const rep = lo === null ? (hi === null ? 0 : round(hi - d.step * 9)) : friendly(lo, hi, d.step);
    cells.push({ rep, lo, hi });
  };
  let from = d.min;
  for (const t of ts) {
    span(from, round(t - d.step));
    cells.push({ rep: t, lo: t, hi: t });
    from = round(t + d.step);
  }
  span(from, d.max);
  return cells;
}

const shown = (v: string, d: { spelling: Record<string, string> }) => d.spelling[v] ?? v;

export function formatValue(v: number | string, d?: Domain): string {
  // "Anything else" reads better as what it is not: "not Alaska or Hawaii".
  if (d?.kind === 'enum') return v === OTHER ? `not ${d.values.map((x) => shown(x, d)).join(' or ')}` : shown(String(v), d);
  if (typeof v === 'string' || d?.kind !== 'num') return String(v);
  const text = /[$€£]/.test(d.unit) && !Number.isInteger(v) ? v.toFixed(2) : String(v);
  if (/[$€£]/.test(d.unit)) return v < 0 ? `-${d.unit}${text.slice(1)}` : d.unit + text;
  return d.unit === '%' ? `${text}%` : d.unit ? `${text} ${d.unit}` : text;
}

function describe(picks: number[], cells: Cell[], d: Domain): string | null {
  if (picks.length === cells.length) return null;
  if (d.kind === 'enum') {
    const names = (idx: number[]) => idx.map((i) => shown(String(cells[i]!.rep), d)).join(' or ');
    if (!d.open || !picks.includes(cells.length - 1)) return `${d.attr} is ${names(picks)}`;
    return `${d.attr} is not ${names(cells.map((_, i) => i).filter((i) => !picks.includes(i)))}`;
  }
  const runs: [Cell, Cell][] = [];
  picks.forEach((p, i) => {
    if (i && picks[i - 1] === p - 1) runs[runs.length - 1]![1] = cells[p]!;
    else runs.push([cells[p]!, cells[p]!]);
  });
  const f = (n: number) => formatValue(n, d);
  return runs.map(([a, b]) => {
    if (a.lo !== null && a.lo === b.hi) return `${d.attr} is exactly ${f(a.lo)}`;
    if (b.hi === null) return a.lo === null ? `${d.attr} is anything` : `${d.attr} is ${f(a.lo)} or more`;
    if (a.lo === null) return `${d.attr} is ${f(b.hi)} or less`;
    return `${d.attr} is from ${f(a.lo)} to ${f(b.hi)}`;
  }).join(', or ');
}

/** Joins single cells into as few readable regions as a greedy pass allows. */
function merge(cells: number[][], width: number): number[][][] {
  let boxes = cells.map((c) => c.map((i) => [i]));
  for (let k = 0; k < width; k++) {
    const groups = new Map<string, number[][]>();
    for (const b of boxes) {
      const key = JSON.stringify(b.map((s, j) => (j === k ? 0 : s)));
      const g = groups.get(key);
      if (g) g[k] = [...g[k]!, ...b[k]!].sort((x, y) => x - y);
      else groups.set(key, b.map((s) => [...s]));
    }
    boxes = [...groups.values()];
  }
  return boxes;
}

export interface Decision { value: string | null; winners: Rule[]; conflict: boolean }

export function decide(set: RuleSet, field: string, p: Point): Decision {
  const inField = set.rules.filter((r) => r.outcomes.some((o) => o.field === field));
  const fired = inField.filter((r) => r.when && holds(r.when, p));
  const pool = fired.length ? fired : inField.filter((r) => !r.when);
  const ids = new Set(pool.map((r) => r.id));
  const beats = (a: string, b: string) => set.overrides.some((o) => o.winner === a && o.loser === b);
  // Two rules that override each other cancel out, so the conflict stays visible.
  const winners = pool.filter((r) => ![...ids].some((o) => beats(o, r.id) && !beats(r.id, o)));
  const live = winners.length ? winners : pool;
  const values = new Set(live.map((r) => valueOf(r, field)));
  return { value: values.size === 1 ? [...values][0]! : null, winners: live, conflict: values.size > 1 };
}

const valueOf = (r: Rule, field: string) => r.outcomes.find((o) => o.field === field)!.value;

export function analyze(set: RuleSet): Analysis {
  const out: Analysis = { findings: [], tests: [], skipped: [], casesChecked: 0 };
  const fields = [...new Set(set.rules.flatMap((r) => r.outcomes.map((o) => o.field)))];
  for (const field of fields) analyzeField(set, field, out);
  const rank = { conflict: 0, gap: 1, dead: 2, redundant: 3 };
  // Within a kind, follow the order the rules were written in.
  const order = (f: Finding) => f.ruleIds.reduce((n, id) => n * 10_000 + set.rules.findIndex((r) => r.id === id), 0);
  out.findings.sort((a, b) => rank[a.kind] - rank[b.kind] || (a.kind === 'conflict' ? order(a) - order(b) : 0));
  out.findings.forEach((f, i) => { f.id = `F${i + 1}`; });
  return out;
}

function analyzeField(set: RuleSet, field: string, out: Analysis): void {
  const rules = set.rules.filter((r) => r.outcomes.some((o) => o.field === field));
  const attrs = [...new Set(rules.flatMap((r) => (r.when ? attrsOf(r.when) : [])))];
  const doms = attrs.map((a) => set.domains[a]!), cells = doms.map(cellsOf);
  const total = cells.reduce((n, c) => n * c.length, 1);
  if (total > MAX_CASES) {
    out.skipped.push({ field, reason: `${attrs.length} conditions combine into more than ${MAX_CASES} different cases` });
    return;
  }
  out.casesChecked += total;

  const point = (idx: number[]): Point => Object.fromEntries(attrs.map((a, k) => [a, cells[k]![idx[k]!]!.rep]));
  const pairs = new Map<string, { rules: [Rule, Rule]; cells: number[][] }>();
  const gaps: number[][] = [];
  const matched = new Map<string, Set<number>>(), won = new Set<string>();
  rules.forEach((r) => matched.set(r.id, new Set()));

  const idx = attrs.map(() => 0);
  for (let n = 0; n < total; n++) {
    const p = point(idx), d = decide(set, field, p);
    for (const r of rules) if (r.when && holds(r.when, p)) matched.get(r.id)!.add(n);
    if (!d.winners.length) gaps.push([...idx]);
    d.winners.forEach((r) => { won.add(r.id); if (!r.when) matched.get(r.id)!.add(n); });
    if (d.conflict) {
      d.winners.forEach((a, i) => d.winners.slice(i + 1).forEach((b) => {
        if (valueOf(a, field) === valueOf(b, field)) return;
        const key = `${a.id}|${b.id}`;
        (pairs.get(key) ?? pairs.set(key, { rules: [a, b], cells: [] }).get(key)!).cells.push([...idx]);
      }));
    }
    for (let k = attrs.length - 1; k >= 0; k--) {
      if (++idx[k]! < cells[k]!.length) break;
      idx[k] = 0;
    }
  }

  const region = (list: number[][]) => {
    const boxes = merge(list, attrs.length);
    const words = boxes.map((b) => b.map((s, k) => describe(s, cells[k]!, doms[k]!)).filter(Boolean).join(' and ') || 'every case');
    const exact = (i: number, k: number) => doms[k]!.kind === 'num' && cells[k]![i]!.lo !== null && cells[k]![i]!.lo === cells[k]![i]!.hi;
    const boundary = boxes.length > 0 && boxes.every((b) => b.some((s, k) => s.every((i) => exact(i, k))));
    return { words, boundary };
  };
  const add = (f: Omit<Finding, 'id' | 'field'>) => out.findings.push({ id: '', field, ...f });

  for (const { rules: [a, b], cells: list } of pairs.values()) {
    const { words, boundary } = region(list);
    add({ kind: 'conflict', ruleIds: [a.id, b.id], example: point(list[0]!), regions: words, boundary });
  }
  if (gaps.length) {
    for (const box of merge(gaps, attrs.length)) {
      const first = box.map((s) => s[0]!);
      const all = box.reduce<number[][]>((acc, s) => acc.flatMap((x) => s.map((i) => [...x, i])), [[]]);
      const { words, boundary } = region(all);
      add({ kind: 'gap', ruleIds: [], example: point(first), regions: words, boundary });
    }
  }
  for (const r of rules) {
    const mine = matched.get(r.id)!;
    if (!won.has(r.id)) { add({ kind: 'dead', ruleIds: [r.id], regions: [], boundary: false }); continue; }
    if (!r.when) continue;
    const cover = rules.find((o) => o !== r && o.when && valueOf(o, field) === valueOf(r, field)
      && matched.get(o.id)!.size >= mine.size && [...mine].every((n) => matched.get(o.id)!.has(n))
      && (matched.get(o.id)!.size > mine.size || set.rules.indexOf(o) < set.rules.indexOf(r)));
    if (cover) add({ kind: 'redundant', ruleIds: [r.id, cover.id], regions: [], boundary: false });
  }
  testsFor(set, field, rules, attrs, cells, matched, out);
}

/** Boundary cases around every threshold, plus one case for every rule and every finding. */
function testsFor(
  set: RuleSet, field: string, rules: Rule[], attrs: string[], cells: Cell[][],
  matched: Map<string, Set<number>>, out: Analysis,
): void {
  const seen = new Set<string>();
  const push = (input: Point, why: string) => {
    const key = JSON.stringify(attrs.map((a) => input[a]));
    if (seen.has(key)) return;
    seen.add(key);
    const d = decide(set, field, input);
    out.tests.push({ field, input, expected: d.value, why, ruleIds: d.winners.map((r) => r.id) });
  };
  const at = (n: number): Point => {
    const reps: (number | string)[] = [];
    let rest = n;
    for (let k = attrs.length - 1; k >= 0; k--) {
      const c = cells[k]!;
      reps[k] = c[rest % c.length]!.rep;
      rest = Math.floor(rest / c.length);
    }
    return Object.fromEntries(attrs.map((a, k) => [a, reps[k]!]));
  };
  for (const f of out.findings) if (f.field === field && f.example) push(f.example, f.kind === 'gap' ? 'No rule covers this' : 'Rules disagree here');
  for (const r of rules) {
    // Start from a case this rule settles alone, so its boundary tests have an answer.
    const mine = [...matched.get(r.id)!], wins = mine.filter((n) => decide(set, field, at(n)).winners.includes(r));
    const first = wins.find((n) => !decide(set, field, at(n)).conflict) ?? wins[0] ?? mine[0];
    if (first === undefined) continue;
    const base = at(first);
    push(base, `Typical case for ${r.id}`);
    for (const a of r.when ? new Set(attrsOf(r.when)) : []) {
      const d = set.domains[a]!;
      if (d.kind !== 'num') continue;
      for (const t of thresholdsIn(r.when!, a)) {
        for (const v of [round(t - d.step), t, round(t + d.step)]) {
          if ((d.min !== null && v < d.min) || (d.max !== null && v > d.max)) continue;
          push({ ...base, [a]: v }, `Boundary of ${r.id}`);
        }
      }
    }
  }
}

const thresholdsIn = (e: Expr, attr: string): number[] =>
  e.kind === 'and' || e.kind === 'or' ? [...new Set(e.items.flatMap((x) => thresholdsIn(x, attr)))]
    : e.kind === 'not' ? thresholdsIn(e.item, attr)
      : e.kind === 'num' && e.attr === attr ? [e.value] : [];
