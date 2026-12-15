import { check, ruleForGap, type DecisionRecord } from '../engine/decisions';
import { addComment, gather, readDecisions, UserError, writeDecisions } from './context';
import { questionsComment, testsComment, view, type View } from './report';

export interface Site { cloudId?: string; siteUrl: string }
export const MAX_TEXT = 50_000;

async function load(key: string, site: Site) {
  const gathered = await gather(key, site.cloudId, site.siteUrl);
  const decisions = await readDecisions(gathered.key);
  return { gathered, decisions, ...check(gathered.sources, decisions) };
}

export async function checkIssue(key: string, site: Site): Promise<View> {
  const { gathered, decisions, set, analysis, stale } = await load(key, site);
  return view(set, analysis, gathered, decisions.length, stale.length);
}

export function checkText(text: unknown): View {
  if (typeof text !== 'string' || !text.trim()) throw new UserError('Write at least one rule first.');
  if (text.length > MAX_TEXT) throw new UserError(`That is too long. Keep it under ${MAX_TEXT} characters.`);
  const sources = [{ id: 'text', title: 'Your text', text }];
  const { set, analysis } = check(sources);
  return view(set, analysis, { key: '', notRead: [], usedGraph: false, sources });
}

export type Answer =
  | { kind: 'conflict'; winner: { source: string; text: string }; loser: { source: string; text: string } }
  | { kind: 'gap'; field: string; caseText: string; value: string };

/** The answer names the rules themselves, so a spec edited in the meantime cannot be decided by accident. */
export async function saveDecision(key: string, answer: Answer, accountId: string, site: Site): Promise<View> {
  const { gathered, decisions, set, analysis } = await load(key, site);
  const before = view(set, analysis, gathered);
  const stamp = { by: accountId, at: new Date().toISOString() };
  const changed = new UserError('The rules changed since you opened this. Check again, then decide.');
  let record: DecisionRecord;
  if (answer?.kind === 'conflict') {
    const find = (r: { source: string; text: string }) => set.rules.find((x) => x.source.title === r?.source && x.text === r?.text);
    const winner = find(answer.winner), loser = find(answer.loser);
    if (!winner || !loser || !analysis.findings.some((f) => f.kind === 'conflict' && f.ruleIds.includes(winner.id) && f.ruleIds.includes(loser.id))) throw changed;
    record = { type: 'wins', winner: { sourceId: winner.source.id, text: winner.text }, loser: { sourceId: loser.source.id, text: loser.text }, ...stamp };
  } else if (answer?.kind === 'gap') {
    const f = before.findings.find((x) => x.kind === 'gap' && x.field === answer.field && x.caseText === answer.caseText);
    if (!f || !f.choices.includes(answer.value)) throw changed;
    record = { type: 'rule', text: ruleForGap(set, f, answer.value), ...stamp };
  } else throw new UserError('Choose an answer first.');
  const next = [...decisions, record];
  await writeDecisions(gathered.key, next);
  const after = check(gathered.sources, next);
  return view(after.set, after.analysis, gathered, next.length, after.stale.length);
}

export async function undoDecision(key: string, site: Site): Promise<View> {
  const { gathered, decisions } = await load(key, site);
  const next = decisions.slice(0, -1);
  await writeDecisions(gathered.key, next);
  const after = check(gathered.sources, next);
  return view(after.set, after.analysis, gathered, next.length, after.stale.length);
}

export async function postComment(key: string, what: unknown, site: Site): Promise<void> {
  const v = await checkIssue(key, site);
  if (what === 'tests') {
    if (!v.tests.length) throw new UserError('There are no test cases to post.');
    await addComment(v.key, testsComment(v));
  } else if (what === 'questions') {
    if (!v.findings.some((f) => f.kind === 'conflict' || f.kind === 'gap')) throw new UserError('There are no open questions to post.');
    await addComment(v.key, questionsComment(v));
  } else throw new UserError('Choose what to post: questions or tests.');
}

