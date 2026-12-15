import { analyze } from './analyze';
import { OTHER, parseRules } from './parse';
import type { Analysis, Finding, RuleSet, SourceText } from './types';

/** A person's answer to a finding. Saved on the work item and applied on every later check. */
export type DecisionRecord =
  | { type: 'wins'; winner: RuleRef; loser: RuleRef; by: string; at: string }
  | { type: 'rule'; text: string; by: string; at: string };
export interface RuleRef { sourceId: string; text: string }

export const DECISIONS_ID = 'decisions';

export function check(sources: SourceText[], decisions: DecisionRecord[] = []): { set: RuleSet; analysis: Analysis; stale: DecisionRecord[] } {
  const added = decisions.filter((d) => d.type === 'rule').map((d) => d.text).join('\n');
  const set = parseRules(added ? [...sources, { id: DECISIONS_ID, title: 'Decisions made here', text: added }] : sources);
  const stale: DecisionRecord[] = [];
  for (const d of decisions) {
    if (d.type !== 'wins') continue;
    const find = (ref: RuleRef) => set.rules.find((r) => r.source.id === ref.sourceId && r.text === ref.text);
    const winner = find(d.winner), loser = find(d.loser);
    // If either rule was edited, the old answer no longer speaks for the new text.
    if (winner && loser) set.overrides.push({ winner: winner.id, loser: loser.id });
    else stale.push(d);
  }
  return { set, analysis: analyze(set), stale };
}

/** Writes the rule that closes a gap. Falls back to "Otherwise" when the gap cannot be put in one readable rule. */
export function ruleForGap(set: RuleSet, finding: Finding, value: string): string {
  const fallback = `Otherwise, ${finding.field} is ${value}`;
  const region = finding.regions.length === 1 ? finding.regions[0]! : '';
  if (!region || region === 'every case' || region.includes(OTHER) || region.includes(', or ')) return fallback;
  const text = `If ${region}, then ${finding.field} is ${value}`;
  const probe = parseRules([{ id: 'probe', title: '', text }]);
  const attrs = Object.keys(finding.example ?? {});
  const ok = probe.unread.length === 0 && probe.rules.length === 1 && probe.rules[0]!.outcomes[0]!.field === finding.field
    && Object.keys(probe.domains).every((a) => attrs.includes(a) && probe.domains[a]!.kind === set.domains[a]!.kind);
  return ok ? text : fallback;
}
