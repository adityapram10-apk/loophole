import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { analyze, cellsOf, decide } from '../src/engine/analyze';
import { OTHER, parseRules } from '../src/engine/parse';
import type { Point } from '../src/engine/types';

const read = (text: string) => parseRules([{ id: 's', title: 'Spec', text }]);
const run = (text: string) => { const set = read(text); return { set, ...analyze(set) }; };

describe('reading rules', () => {
  it.each([
    ['If order total is at least $100, shipping is free', { attr: 'order total', op: '>=', value: 100 }],
    ['When the order total is over 1,000 then discount is 10%', { attr: 'order total', op: '>', value: 1000 }],
    ['Shipping is free if order total >= 100', { attr: 'order total', op: '>=', value: 100 }],
    ['If age is 18 or more, access is allowed', { attr: 'age', op: '>=', value: 18 }],
    ['If age is 12 or under, access is denied', { attr: 'age', op: '<=', value: 12 }],
    ['Rule 4: If cart weight is less than 20 kg, carrier is post.', { attr: 'cart weight', op: '<', value: 20 }],
    ['If account age exceeds 30 days, trust is high', { attr: 'account age', op: '>', value: 30 }],
    ['If total is greater than or equal to $200, then discount is 15%', { attr: 'total', op: '>=', value: 200 }],
    ['If total is equal to or greater than 500, then tier is gold', { attr: 'total', op: '>=', value: 500 }],
    ['If total is less than or equal to 1,000, then tier is silver', { attr: 'total', op: '<=', value: 1000 }],
    ['If customer age is 65+, then fare is reduced', { attr: 'customer age', op: '>=', value: 65 }],
    ['If loan amount > 50k then review is manual', { attr: 'loan amount', op: '>', value: 50000 }],
    ['If loan amount is over $1.5k, review is manual', { attr: 'loan amount', op: '>', value: 1500 }],
  ])('%s', (line, want) => {
    const set = read(line);
    expect(set.unread).toEqual([]);
    expect(set.rules[0]!.when).toMatchObject({ kind: 'num', ...want });
  });

  it('reads "else" and "isn\'t"', () => {
    const { set } = run("If user isn't verified, then withdrawal is blocked\nELSE withdrawal = allowed");
    expect(set.unread).toEqual([]);
    expect(set.rules[0]!.when).toMatchObject({ attr: 'user', values: ['verified'], negated: true });
    expect(set.rules[1]!.when).toBeNull();
  });
  it('leaves words such as 4K and 18+ alone when they are values', () => {
    const set = read('If screen is 4K, then rating is 18+');
    expect(set.rules[0]!.when).toMatchObject({ attr: 'screen', value: 4 });
    expect(set.rules[0]!.outcomes[0]!.value).toBe('18+');
  });
  it.each([
    'Orders over $100 ship free',
    'Expenses under $1,000 require manager approval',
    'Free shipping on orders over $100',
    'If order is placed before 2pm, then delivery is same day',
    'Else if country is US, shipping is $5',
  ])('never skips a likely rule in silence: %s', (text) => {
    const set = read(text);
    expect([set.rules.length, set.unread.length]).toEqual([0, 1]);
  });
  it.each(['We shipped version 3 last week.', 'See the over-the-counter list for 2027.', 'The team meets on Monday.'])('ignores plain prose: %s', (text) => {
    expect(read(text).unread).toEqual([]);
  });

  it('reads lists of values', () => {
    const set = read('If country is US, Canada or Mexico, then region is NA');
    expect(set.rules[0]!.when).toMatchObject({ values: ['us', 'canada', 'mexico'], negated: false });
  });
  it('keeps "and" tighter than "or" and says so', () => {
    const set = read('If plan is pro and seats is over 5 or plan is enterprise, support is priority');
    expect(set.rules[0]!.when).toMatchObject({ kind: 'or' });
    expect(set.assumptions.join()).toContain('"and" is applied first');
  });
  it('reads unless, has and between', () => {
    const set = read('If age is between 18 and 65 unless customer has a ban, entry is allowed');
    expect(set.unread).toEqual([]);
    expect(set.rules[0]!.when).toMatchObject({ kind: 'and' });
  });
  it.each([
    'If the moon is full, reject the order',
    'Users must verify their email',
    'If (a is 1 or b is 2) and c is 3, d is 4',
    'If total is at least $100, shipping is free\nIf total is at least 100 kg, shipping is paid',
  ])('reports what it cannot read: %s', (text) => expect(read(text).unread.length).toBe(1));
  it('ignores prose', () => {
    const set = read('Background\nThis story covers checkout.');
    expect([set.rules.length, set.unread.length]).toEqual([0, 0]);
  });
  it('does not keep thresholds from a line it rejected', () => {
    expect(Object.keys(read('If total is over 5 and (x), y is 1').domains)).toEqual([]);
  });
  it('is not confused by object property names', () => {
    const { findings } = run('If constructor is toString, __proto__ is yes');
    expect(findings.some((f) => f.kind === 'gap')).toBe(true);
  });
});

describe('finding loopholes', () => {
  it('finds two rules that disagree and proves it with a case', () => {
    const { findings } = run(`If order total is at least $100, shipping is free
If destination is international, shipping is paid
Otherwise, shipping is paid`);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ kind: 'conflict', ruleIds: ['R1', 'R2'], example: { 'order total': 100, destination: 'international' } });
  });
  it('finds the forgotten exact boundary', () => {
    const { findings } = run('If age is over 18, entry is allowed\nIf age is under 18, entry is denied');
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ kind: 'gap', boundary: true, example: { age: 18 }, regions: ['age is exactly 18 '.trim()] });
  });
  it('finds the double-claimed boundary', () => {
    const { findings } = run('If age is at least 18, entry is allowed\nIf age is at most 18, entry is denied');
    expect(findings).toMatchObject([{ kind: 'conflict', boundary: true, example: { age: 18 } }]);
  });
  it('treats an unlisted value as a gap until the list is closed', () => {
    const rules = 'If plan is free, support is email\nIf plan is pro, support is chat';
    expect(run(rules).findings).toMatchObject([{ kind: 'gap', example: { plan: OTHER } }]);
    expect(run(`Plan can be free or pro\n${rules}`).findings).toEqual([]);
  });
  it('lets an override settle a conflict', () => {
    const { findings } = run('If a is yes, r is 1\nIf b is yes, r is 2\nOtherwise, r is 3\nRule 2 overrides rule 1');
    expect(findings).toEqual([]);
  });
  it('keeps a conflict when two rules override each other', () => {
    const { findings } = run('If a is yes, r is 1\nIf b is yes, r is 2\nOtherwise, r is 3\nRule 2 overrides rule 1\nRule 1 overrides rule 2');
    expect(findings).toMatchObject([{ kind: 'conflict' }]);
  });
  it('keeps mutual overrides from hiding either rule behind a third', () => {
    const set = read('If a is yes, r is 1\nIf b is yes, r is 2\nIf c is yes, r is 3\nRule 1 overrides rule 2\nRule 2 overrides rule 1');
    expect(decide(set, 'r', { a: 'yes', b: 'yes', c: 'yes' }).winners.map((r) => r.id)).toEqual(['R1', 'R2', 'R3']);
  });
  it('finds rules that can never apply', () => {
    const { findings } = run('If age is over 10 and age is under 5, r is 1\nOtherwise, r is 2');
    expect(findings).toMatchObject([{ kind: 'dead', ruleIds: ['R1'] }]);
  });
  it('finds rules that add nothing', () => {
    const { findings } = run('If age is over 10, r is 1\nIf age is over 20, r is 1\nOtherwise, r is 2');
    expect(findings).toMatchObject([{ kind: 'redundant', ruleIds: ['R2', 'R1'] }]);
  });
  it('compares rules from different places', () => {
    const set = parseRules([
      { id: 'SHOP-1', title: 'SHOP-1', text: 'If days since delivery is at most 30 days, refund is allowed\nOtherwise, refund is denied' },
      { id: 'p1', title: 'Refund policy', text: 'If item is final sale, refund is denied' },
    ]);
    const [f] = analyze(set).findings;
    expect(f).toMatchObject({ kind: 'conflict' });
    expect(f!.ruleIds.map((id) => set.rules.find((r) => r.id === id)!.source.id)).toEqual(['SHOP-1', 'p1']);
  });
  it('says "not checked" instead of "clean" when there are too many cases', () => {
    const many = Array.from({ length: 12 }, (_, i) => `If x${i} is between 10 and 20, r is ${i}`).join('\n');
    const a = run(many);
    expect(a.skipped).toHaveLength(1);
    expect(a.findings).toEqual([]);
  });
  it('writes boundary tests with the expected result', () => {
    const { tests } = run('If order total is at least $100, shipping is free\nOtherwise, shipping is paid');
    const by = Object.fromEntries(tests.map((t) => [t.input['order total'], t.expected]));
    expect(by).toMatchObject({ 99.99: 'paid', 100: 'free', 100.01: 'free' });
  });
});

/**
 * The oracle below shares no code with the engine: it keeps its own copy of the
 * rules and evaluates every integer point of a small world by brute force.
 */
describe('agreement with a brute-force oracle', () => {
  type R = { lo: number; hi: number; plan: string | null; out: string };
  const rule = fc.record({ lo: fc.integer({ min: 0, max: 12 }), len: fc.integer({ min: 0, max: 6 }), plan: fc.constantFrom(null, 'free', 'pro'), out: fc.constantFrom('a', 'b') })
    .map(({ lo, len, plan, out }): R => ({ lo, hi: Math.min(12, lo + len), plan, out }));
  const PLANS = ['free', 'pro'];

  it('finds a conflict, gap, or neither exactly where brute force does', () => {
    fc.assert(fc.property(fc.array(rule, { minLength: 1, maxLength: 5 }), (rs) => {
      const text = ['N can be from 0 to 12', 'Plan can be free or pro',
        ...rs.map((r) => `If n is between ${r.lo} and ${r.hi}${r.plan ? ` and plan is ${r.plan}` : ''}, res is ${r.out}`)].join('\n');
      const { set, findings } = run(text);
      expect(set.unread).toEqual([]);
      let conflict = false, gap = false;
      for (let n = 0; n <= 12; n++) for (const plan of PLANS) {
        const outs = new Set(rs.filter((r) => n >= r.lo && n <= r.hi && (!r.plan || r.plan === plan)).map((r) => r.out));
        if (outs.size > 1) conflict = true;
        if (outs.size === 0) gap = true;
        const d = decide(set, 'res', { n, plan });
        expect(d.conflict).toBe(outs.size > 1);
        expect(d.value).toBe(outs.size === 1 ? [...outs][0] : null);
      }
      expect(findings.some((f) => f.kind === 'conflict')).toBe(conflict);
      expect(findings.some((f) => f.kind === 'gap')).toBe(gap);
      for (const f of findings) if (f.example) {
        const e = f.example as { n: number; plan?: string };
        const outs = new Set(rs.filter((r) => e.n >= r.lo && e.n <= r.hi && (!r.plan || r.plan === e.plan)).map((r) => r.out));
        expect(f.kind === 'gap' ? outs.size === 0 : outs.size > 1).toBe(true);
      }
    }), { numRuns: 2000 });
  });

  it('puts every value in exactly one cell', () => {
    fc.assert(fc.property(fc.uniqueArray(fc.integer({ min: 0, max: 40 }), { minLength: 1, maxLength: 6 }), (ts) => {
      const cells = cellsOf({ kind: 'num', attr: 'n', thresholds: ts.sort((a, b) => a - b), step: 1, min: 0, max: 40, unit: '' });
      for (let v = 0; v <= 40; v++) expect(cells.filter((c) => v >= c.lo! && v <= c.hi!)).toHaveLength(1);
      for (const c of cells) expect(Number(c.rep) >= c.lo! && Number(c.rep) <= c.hi!).toBe(true);
    }));
  });

  it('never crashes on arbitrary text', () => {
    const word = fc.constantFrom('if', 'when', 'then', 'otherwise', 'a', 'b', 'is', 'not', 'and', 'or', 'unless', ',', '5', '$10', 'between', 'over', 'rule 1', 'can be', 'from', 'to', 'has', '(', '\n', '%', '->');
    fc.assert(fc.property(fc.array(word, { maxLength: 30 }), (w) => { const s: Point | unknown = run(w.join(' ')); expect(s).toBeTruthy(); }), { numRuns: 3000 });
  });
});
