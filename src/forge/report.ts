import { formatValue } from '../engine/analyze';
import type { Analysis, Finding, Point, RuleSet, TestCase } from '../engine/types';
import type { Gathered } from './context';
import { bold, bullets, doc, h, p, table } from './adf';

export const caseText = (set: RuleSet, point: Point): string =>
  Object.entries(point).map(([a, v]) => `${a}: ${formatValue(v, set.domains[a])}`).join(', ') || 'any case';

const resultOf = (set: RuleSet, id: string, field: string) => set.rules.find((r) => r.id === id)!.outcomes.find((o) => o.field === field)!.value;
const say = (set: RuleSet, value: string) => set.spelling[value] ?? value;

export function headline(set: RuleSet, f: Finding): string {
  switch (f.kind) {
    case 'conflict': return `Is ${f.field} ${f.ruleIds.map((id) => say(set, resultOf(set, id, f.field))).join(' or ')}? Two rules disagree.`;
    case 'gap': return f.boundary && f.regions.length ? `Nobody decided ${f.field} when ${f.regions.slice(0, 2).join(', or ')}.` : `Nobody decided ${f.field} for this case.`;
    case 'dead': return `A rule for ${f.field} never takes effect.`;
    case 'redundant': return `A rule for ${f.field} repeats another one.`;
  }
}

export interface View {
  key: string;
  rules: { id: string; text: string; source: string; url?: string }[];
  findings: (Finding & { headline: string; caseText: string; choices: string[] })[];
  tests: (TestCase & { caseText: string })[];
  unread: { text: string; reason: string; source: string }[];
  notRead: Gathered['notRead'];
  skipped: Analysis['skipped'];
  assumptions: string[];
  casesChecked: number;
  sources: { title: string; url?: string; rules: number }[];
  usedGraph: boolean;
  decisions: number;
  staleDecisions: number;
}

export function view(set: RuleSet, a: Analysis, g: Pick<Gathered, 'key' | 'notRead' | 'usedGraph' | 'sources'>, decisions = 0, staleDecisions = 0): View {
  return {
    key: g.key,
    rules: set.rules.map((r) => ({ id: r.id, text: r.text, source: r.source.title, url: r.source.url })),
    findings: a.findings.map((f) => ({
      ...f, headline: headline(set, f), caseText: f.example ? caseText(set, f.example) : '',
      choices: f.kind === 'gap' ? [...new Set(set.rules.flatMap((r) => r.outcomes.filter((o) => o.field === f.field).map((o) => say(set, o.value))))] : [],
    })),
    tests: a.tests.map((t) => ({ ...t, expected: t.expected === null ? null : say(set, t.expected), caseText: caseText(set, t.input) })),
    unread: set.unread.map((u) => ({ text: u.text, reason: u.reason, source: u.source.title })),
    notRead: g.notRead, skipped: a.skipped, assumptions: set.assumptions, casesChecked: a.casesChecked,
    sources: g.sources.map((s) => ({ title: s.title, url: s.url, rules: set.rules.filter((r) => r.source.id === s.id).length })),
    usedGraph: g.usedGraph, decisions, staleDecisions,
  };
}

/** The compact form given to agents. It always says what was not checked. */
export function forAgent(v: View) {
  const open = v.findings.filter((f) => f.kind === 'conflict' || f.kind === 'gap');
  const incomplete = v.unread.length + v.notRead.length + v.skipped.length > 0;
  return {
    workItem: v.key || undefined,
    status: !v.rules.length ? 'NO_RULES_FOUND' : open.length ? 'OPEN_QUESTIONS' : incomplete ? 'NO_LOOPHOLES_IN_WHAT_WAS_READ' : 'NO_LOOPHOLES',
    rules: v.rules.map(({ id, text, source }) => ({ id, text, source })),
    findings: v.findings.map((f) => ({ id: f.id, kind: f.kind, question: f.headline, provingCase: f.caseText || undefined, where: f.regions.slice(0, 5), rules: f.ruleIds })),
    notChecked: { lines: v.unread, sources: v.notRead, results: v.skipped },
    assumptions: v.assumptions,
    casesChecked: v.casesChecked,
  };
}

export const testRows = (v: View): string[][] => [
  ['#', 'Given', 'Expect', 'Why'],
  ...v.tests.map((t, i) => [String(i + 1), t.caseText, t.expected === null ? `${t.field}: UNDECIDED` : `${t.field}: ${t.expected}`, t.why]),
];

export function questionsComment(v: View) {
  const open = v.findings.filter((f) => f.kind === 'conflict' || f.kind === 'gap');
  const rule = (id: string) => { const r = v.rules.find((x) => x.id === id)!; return `${r.text} (${r.source})`; };
  return doc(
    h(`${open.length} open ${open.length === 1 ? 'question' : 'questions'} in the rules`),
    ...open.flatMap((f) => [
      p(bold(f.headline), f.caseText && !f.boundary ? ` Example: ${f.caseText}.` : ''),
      ...(f.ruleIds.length ? [bullets(f.ruleIds.map((id) => p(rule(id))))] : []),
    ]),
  );
}
export const testsComment = (v: View) => doc(h('Test cases from the rules'), table(testRows(v)));
