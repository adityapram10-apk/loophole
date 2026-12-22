import type { Domain, Expr, NumOp, Override, Rule, RuleSet, Source, SourceText, Unread } from './types';

/** Stands for every value the rules never mention. */
export const OTHER = 'anything else';
const MAX_LINE = 600;
const MAX_LINES = 2000;

class ReadError extends Error {}

/** A comparison with a number, such as "over $100". Prose that contains one is probably a rule. */
const LIMIT = /(?:>=|≥|<=|≤|>|<|\b(?:over|above|more than|greater than|under|below|less than|fewer than|up to|exceeds?|exceeding))\s*[$€£]?\d/i;

const NUM = String.raw`[$€£]?\s?-?\d+(?:\.\d+)?(?:\s?%|\s?[a-z]+(?:\s[a-z]+)?)?`;
const OPS: [RegExp, NumOp][] = [
  [/^(?:>=|≥|at least|no less than|not less than|a minimum of)$/, '>='],
  [/^(?:<=|≤|at most|no more than|not more than|up to|a maximum of)$/, '<='],
  [/^(?:>|over|above|more than|greater than|exceeds|after)$/, '>'],
  [/^(?:<|under|below|less than|fewer than|before)$/, '<'],
  [/^(?:!=|≠)$/, '!='],
  [/^(?:=|==|exactly|equals|equal to)$/, '='],
];
const OP_WORDS =
  '>=|≥|<=|≤|!=|≠|==|=|>|<|at least|no less than|not less than|a minimum of|at most|no more than|not more than|up to|a maximum of|over|above|more than|greater than|exceeds|after|under|below|less than|fewer than|before|exactly|equals|equal to';

const round = (n: number) => Math.round(n * 1e6) / 1e6;
const clean = (s: string) => s.trim().replace(/\s+/g, ' ');
const typed = (s: string) => clean(s).replace(/^(?:the|a|an|their|its)\s+/i, '').replace(/^["'“]|["'”]$/g, '');
const name = (s: string) => typed(s).toLowerCase();

interface Num { value: number; unit: string }
function parseNum(s: string): Num | null {
  const m = /^([$€£])?\s?(-?\d+(?:\.\d+)?)\s?(%|[a-z]+(?:\s[a-z]+)?)?$/i.exec(clean(s));
  if (!m) return null;
  return { value: Number(m[2]), unit: m[1] ?? (m[3] ?? '').toLowerCase().replace(/^(day|week|month|year|hour|minute|item|point|user|seat)$/, '$1s') };
}

class Reader {
  units = new Map<string, string>();
  thresholds = new Map<string, Set<number>>();
  values = new Map<string, Set<string>>();
  declared = new Map<string, { values: string[] } | { min: number; max: number }>();
  assumptions = new Set<string>();
  spelling: Record<string, string> = Object.create(null);

  /** Reads are staged, so a line that fails halfway leaves nothing behind. */
  private staged: (() => void)[] = [];
  private stagedKind = new Map<string, 'num' | 'enum'>();
  private stagedUnit = new Map<string, string>();
  begin() { this.staged = []; this.stagedKind.clear(); this.stagedUnit.clear(); }
  commit() { for (const f of this.staged) f(); this.begin(); }

  literal(s: string): string {
    const shown = typed(s).replace(/[.;]$/, ''), key = shown.toLowerCase();
    if (key === 'true' || key === 'false') return key === 'true' ? 'yes' : 'no';
    this.staged.push(() => { this.spelling[key] ??= shown; });
    return key;
  }
  private kindOf(attr: string) {
    if (this.stagedKind.has(attr)) return this.stagedKind.get(attr);
    if (this.thresholds.has(attr)) return 'num';
    return this.values.has(attr) ? 'enum' : undefined;
  }
  num(attr: string, n: Num): number {
    if (this.kindOf(attr) === 'enum') throw new ReadError(`"${attr}" is used both as a number and as a word`);
    const unit = this.stagedUnit.get(attr) ?? this.units.get(attr) ?? '';
    if (unit && n.unit && unit !== n.unit) throw new ReadError(`"${attr}" mixes units (${unit} and ${n.unit})`);
    this.stagedKind.set(attr, 'num');
    if (n.unit) this.stagedUnit.set(attr, n.unit);
    this.staged.push(() => {
      if (n.unit) this.units.set(attr, n.unit);
      (this.thresholds.get(attr) ?? this.thresholds.set(attr, new Set()).get(attr)!).add(n.value);
    });
    return n.value;
  }
  enum(attr: string, vals: string[]): string[] {
    if (this.kindOf(attr) === 'num') throw new ReadError(`"${attr}" is used both as a number and as a word`);
    if (vals.some((v) => !v || v === OTHER)) throw new ReadError('a value is missing');
    this.stagedKind.set(attr, 'enum');
    this.staged.push(() => {
      const set = this.values.get(attr) ?? this.values.set(attr, new Set()).get(attr)!;
      vals.forEach((v) => set.add(v));
    });
    return vals;
  }
  declare(attr: string, d: { values: string[] } | { min: number; max: number }) {
    if (this.declared.has(attr)) throw new ReadError(`the possible values of "${attr}" are listed twice`);
    this.staged.push(() => this.declared.set(attr, d));
  }

  atom(raw: string): Expr | null {
    const s = clean(raw);
    if (/\d\s?[ap]\.?m\b/i.test(s)) throw new ReadError('times of day are not supported yet');
    let m = new RegExp(`^(.+?) (?:is |are )?(?:between|from) (${NUM}) ~ (${NUM})$`, 'i').exec(s);
    if (m) {
      const attr = name(m[1]!), lo = parseNum(m[2]!), hi = parseNum(m[3]!);
      if (!lo || !hi) return null;
      if (lo.value > hi.value) throw new ReadError('the range runs backwards');
      this.assumptions.add('"between" includes both ends.');
      return { kind: 'and', items: [
        { kind: 'num', attr, op: '>=', value: this.num(attr, lo) },
        { kind: 'num', attr, op: '<=', value: this.num(attr, hi) },
      ] };
    }
    m = new RegExp(`^(.+?)\\s*(?:\\b(?:is|are|was)\\s+)?(?<![a-z])(${OP_WORDS})\\s*(${NUM})$`, 'i').exec(s);
    if (m) {
      const attr = name(m[1]!), n = parseNum(m[3]!), word = m[2]!.toLowerCase();
      const op = OPS.find(([re]) => re.test(word))?.[1];
      if (!n || !op) return null;
      return { kind: 'num', attr, op, value: this.num(attr, n) };
    }
    m = /^(.+?)\s*(?:\b(?:is|are|equals)\b|!=|=)\s*(not\s+)?(?:(?:one of|in|either)\s+)?(.+)$/i.exec(s);
    if (m) {
      const attr = name(m[1]!), n = parseNum(m[3]!), negated = Boolean(m[2]) || /!=/.test(s);
      if (n) return { kind: 'num', attr, op: negated ? '!=' : '=', value: this.num(attr, n) };
      if (new RegExp(`(?:^|\\s)(?:${OP_WORDS})(?:\\s|$)`, 'i').test(m[3]!)) return null;
      return { kind: 'enum', attr, values: this.enum(attr, [this.literal(m[3]!)]), negated };
    }
    m = /^(.+?) (has|have|does not have|doesn't have) (no |a |an |any )?(.+)$/i.exec(s);
    if (m) {
      const attr = `${name(m[1]!)} has ${name(m[4]!)}`;
      const negated = /not|n't/i.test(m[2]!) || /^no /i.test(m[3] ?? '');
      this.enum(attr, ['yes', 'no']);
      return { kind: 'enum', attr, values: [negated ? 'no' : 'yes'], negated: false };
    }
    return null;
  }

  condition(raw: string): Expr {
    if (/[()]/.test(raw)) throw new ReadError('brackets are not supported; write one rule per line instead');
    const parts = raw.split(/\s+unless\s+/i);
    if (parts.length > 2) throw new ReadError('use "unless" only once per rule');
    const main = this.flat(parts[0]!);
    return parts[1] === undefined ? main : { kind: 'and', items: [main, { kind: 'not', item: this.flat(parts[1]) }] };
  }

  private flat(raw: string): Expr {
    const s = clean(raw)
      .replace(new RegExp(`\\b(between|from) (${NUM}?) (?:and|to) `, 'gi'), '$1 $2 ~ ')
      .replace(/\b(?:is |are )?([$€£]?\s?-?\d+(?:\.\d+)?(?:\s?%|\s[a-z]+)?) or (?:more|above|over|higher|greater|later)\b/gi, 'is at least $1')
      .replace(/\b(?:is |are )?([$€£]?\s?-?\d+(?:\.\d+)?(?:\s?%|\s[a-z]+)?) or (?:less|below|under|lower|fewer|earlier)\b/gi, 'is at most $1');
    const tokens = s.replace(/\b(?:is |are )?([$€£]?\d+(?:\.\d+)?)\+(?=\s|,|$)/g, 'is at least $1').split(/\s*(,\s*(?:and|or)\s|,|\sand\s|\sor\s)\s*/i);
    const groups: Expr[][] = [[]];
    let sawAnd = false;
    for (let i = 0; i < tokens.length; i += 2) {
      const text = tokens[i]!, join = (tokens[i - 1] ?? '').replace(',', '').trim().toLowerCase();
      const comma = (tokens[i - 1] ?? '').includes(',');
      const atom = this.atom(text);
      const group = groups[groups.length - 1]!, prev = group[group.length - 1];
      if (!atom) {
        // "country is US, Canada or Mexico": a bare word continues the list before it.
        if (i > 0 && join !== 'and' && prev?.kind === 'enum' && /^[\p{L}\p{N}][\p{L}\p{N} _-]*$/u.test(text)) {
          prev.values.push(...this.enum(prev.attr, [this.literal(text)]));
          continue;
        }
        throw new ReadError(`could not read the condition "${text}"`);
      }
      if (i > 0 && comma && !join) throw new ReadError('join conditions with "and" or "or", not a comma');
      if (join === 'or') groups.push([atom]);
      else { if (join === 'and') sawAnd = true; group.push(atom); }
    }
    if (groups.length > 1 && sawAnd) this.assumptions.add('Where a rule mixes "and" with "or", "and" is applied first.');
    const ors = groups.map((g): Expr => (g.length === 1 ? g[0]! : { kind: 'and', items: g }));
    return ors.length === 1 ? ors[0]! : { kind: 'or', items: ors };
  }
}

function outcomes(raw: string, r: Reader): { field: string; value: string }[] {
  const one = (s: string) => {
    const m = /^(.+?)\s+(?:is|are|=|must be|should be|will be|becomes|costs?)\s+(.+)$/i.exec(clean(s).replace(/[.;]$/, ''));
    if (!m || /^(?:if|when|it|this|that|there|then)\b/i.test(m[1]!)) return null;
    return { field: name(m[1]!), value: r.literal(m[2]!) };
  };
  const parts = raw.split(/\s+and\s+/i).map(one);
  const list = parts.every((p) => p) ? parts : [one(raw)];
  if (!list.every((p) => p)) throw new ReadError('write the result as "<something> is <value>"');
  const result = list as { field: string; value: string }[];
  if (new Set(result.map((o) => o.field)).size !== result.length) throw new ReadError('the same result is set twice in one rule');
  return result;
}

/** Rewrites common ways of saying the same thing into the forms the reader knows. */
function normalise(s: string): string {
  return s
    .replace(/[’‘]/g, "'")
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/([$€£]|(?<!\b(?:is|are|be) )(?<![\w.$€£]))(\d+(?:\.\d+)?)k\b/gi, (_, sign: string, n: string) => sign + round(Number(n) * 1000))
    .replace(/\b(?:(?:greater|more|higher) than or equal(?:s)? to|equal to or (?:greater|more|higher) than)\b/gi, 'at least')
    .replace(/\b(?:(?:less|fewer|lower) than or equal(?:s)? to|equal to or (?:less|fewer|lower) than)\b/gi, 'at most')
    .replace(/\b(is|are|was)n't\b/gi, '$1 not');
}

type Line =
  | { type: 'rule'; label?: number; when: Expr | null; outcomes: Rule['outcomes'] }
  | { type: 'override'; winner: number; loser: number }
  | { type: 'declaration' }
  | { type: 'prose' };

function readLine(text: string, r: Reader): Line {
  const label = /^(?:rule|ac)\s*#?(\d+)\s*[:.)-]\s*/i.exec(text);
  const body = normalise(text.slice(label?.[0].length ?? 0)).replace(/[.;]\s*$/, '').trim();
  const tag = label ? Number(label[1]) : undefined;

  let m = /^rule\s*#?(\d+) (?:overrides|wins over|beats|takes precedence over|takes priority over) rule\s*#?(\d+)$/i.exec(body);
  if (m) return { type: 'override', winner: Number(m[1]), loser: Number(m[2]) };

  m = /^(?:otherwise|else(?! if\b)|in all other cases|in any other case|by default)[,:]?\s+(.+)$/i.exec(body);
  if (m) return { type: 'rule', label: tag, when: null, outcomes: outcomes(m[1]!, r) };

  m = /^(?:if|when)\s+(.+)$/i.exec(body);
  if (m) {
    const rest = m[1]!;
    const cuts = [...rest.matchAll(/,?\s+then\s+|\s*(?:->|→|=>)\s*/gi)];
    const commas = cuts.length ? [] : [...rest.matchAll(/,\s*|:\s+/g)].reverse();
    let failure: unknown = new ReadError('put a comma or "then" between the condition and the result');
    for (const c of cuts.length ? cuts.slice(0, 1) : commas) {
      try {
        r.begin();
        const out = outcomes(rest.slice(c.index + c[0].length), r);
        return { type: 'rule', label: tag, when: r.condition(rest.slice(0, c.index)), outcomes: out };
      } catch (e) { failure = e; }
    }
    throw failure;
  }

  m = /^(.+?) can be from (\S+) to (\S+)$/i.exec(body);
  if (m) {
    const attr = name(m[1]!), lo = parseNum(m[2]!), hi = parseNum(m[3]!);
    if (!lo || !hi || lo.value >= hi.value) throw new ReadError('could not read the range');
    r.num(attr, lo); r.num(attr, hi); r.declare(attr, { min: lo.value, max: hi.value });
    return { type: 'declaration' };
  }
  m = /^(.+?) can (?:only )?be (?:one of:? |either )?(.+)$/i.exec(body);
  if (m && /,|\sor\s/i.test(m[2]!)) {
    const attr = name(m[1]!), vals = m[2]!.split(/\s*,\s*(?:or\s+)?|\s+or\s+/i).map((v) => r.literal(v)).filter(Boolean);
    r.enum(attr, vals); r.declare(attr, { values: [...new Set(vals)] });
    return { type: 'declaration' };
  }

  m = /^(.+?),?\s+(?:if|when)\s+(.+)$/i.exec(body);
  if (m) return { type: 'rule', label: tag, outcomes: outcomes(m[1]!, r), when: r.condition(m[2]!) };

  if (/\b(?:unless|must|only if|always|never|at least|at most|no more than|requires?|required|not allowed|except|else if)\b/i.test(body) || LIMIT.test(body)) {
    throw new ReadError('looks like a rule; start it with "If" and end it with "<something> is <value>"');
  }
  return { type: 'prose' };
}

export function parseRules(sources: SourceText[]): RuleSet {
  const r = new Reader();
  const rules: Rule[] = [], overrides: Override[] = [], unread: Unread[] = [];
  for (const { text, ...source } of sources) {
    const src: Source = source;
    const local: Rule[] = [], wins: { winner: number; loser: number; text: string }[] = [];
    const lines = text.split(/\r?\n/);
    if (lines.length > MAX_LINES) unread.push({ source: src, text: `${lines.length - MAX_LINES} more lines`, reason: 'this source is too long' });
    for (const raw of lines.slice(0, MAX_LINES)) {
      const line = clean(raw.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, ''));
      if (!line) continue;
      if (line.length > MAX_LINE) { unread.push({ source: src, text: `${line.slice(0, 120)}…`, reason: 'this line is too long' }); continue; }
      r.begin();
      try {
        const out = readLine(line, r);
        r.commit();
        if (out.type === 'rule') {
          const label = out.label ?? local.length + 1;
          if (local.some((x) => x.label === label)) unread.push({ source: src, text: line, reason: `two rules are numbered ${label}; "overrides" uses the first one` });
          local.push({ id: `R${rules.length + local.length + 1}`, label, source: src, text: line, when: out.when, outcomes: out.outcomes });
        } else if (out.type === 'override') wins.push({ ...out, text: line });
      } catch (e) {
        if (!(e instanceof ReadError)) throw e;
        unread.push({ source: src, text: line, reason: e.message });
      }
    }
    for (const w of wins) {
      const a = local.find((x) => x.label === w.winner), b = local.find((x) => x.label === w.loser);
      if (a && b && a !== b) overrides.push({ winner: a.id, loser: b.id });
      else unread.push({ source: src, text: w.text, reason: 'there is no such pair of rules in this source' });
    }
    rules.push(...local);
  }
  return { rules, overrides, unread, spelling: r.spelling, ...domains(r) };
}

function domains(r: Reader): { domains: Record<string, Domain>; assumptions: string[] } {
  const out: Record<string, Domain> = Object.create(null);
  const notes = [...r.assumptions];
  for (const [attr, set] of r.thresholds) {
    const t = [...set].sort((a, b) => a - b), d = r.declared.get(attr), unit = r.units.get(attr) ?? '';
    const decimals = Math.max(/[$€£]/.test(unit) ? 2 : 0, ...t.map((n) => (String(n).split('.')[1] ?? '').length));
    const step = round(10 ** -decimals);
    const range = d && 'min' in d ? d : null;
    const min = range ? range.min : t[0]! >= 0 ? 0 : null;
    if (!range && min === 0) notes.push(`"${attr}" is never negative.`);
    notes.push(`"${attr}" moves in steps of ${step}.`);
    out[attr] = { kind: 'num', attr, thresholds: t, step, min, max: range ? range.max : null, unit };
  }
  for (const [attr, set] of r.values) {
    const d = r.declared.get(attr), values = [...set];
    const yesNo = values.every((v) => v === 'yes' || v === 'no');
    if (d && 'values' in d) {
      const extra = values.filter((v) => !d.values.includes(v));
      if (extra.length) notes.push(`"${attr}" is also given as ${extra.join(', ')}, which is not in its list of possible values.`);
    }
    if (!d && !yesNo) notes.push(`"${attr}" can also be something the rules do not mention.`);
    out[attr] = { kind: 'enum', attr, values: yesNo ? ['yes', 'no'] : values, open: !d && !yesNo, spelling: r.spelling };
  }
  const names = Object.keys(out), key = (s: string) => s.split(/[\s_-]+/).map((w) => w.replace(/s$/, '')).sort().join(' ');
  names.forEach((a, i) => names.slice(i + 1).forEach((b) => {
    if (key(a) === key(b)) notes.push(`"${a}" and "${b}" are treated as two different things. Use one spelling if they are the same.`);
  }));
  return { domains: out, assumptions: notes };
}
