export type NumOp = '<' | '<=' | '>' | '>=' | '=' | '!=';

export type Expr =
  | { kind: 'num'; attr: string; op: NumOp; value: number }
  | { kind: 'enum'; attr: string; values: string[]; negated: boolean }
  | { kind: 'and' | 'or'; items: Expr[] }
  | { kind: 'not'; item: Expr };

/** Where a rule was written. */
export interface Source { id: string; title: string; url?: string }
export interface SourceText extends Source { text: string }

export interface Rule {
  id: string;
  /** Number used by "Rule 2 overrides rule 1" within the same source. */
  label: number;
  source: Source;
  text: string;
  /** null for "Otherwise ..." rules. */
  when: Expr | null;
  outcomes: { field: string; value: string }[];
}

export interface Override { winner: string; loser: string }
export interface Unread { source: Source; text: string; reason: string }

export type Domain =
  | { kind: 'num'; attr: string; thresholds: number[]; step: number; min: number | null; max: number | null; unit: string }
  | { kind: 'enum'; attr: string; values: string[]; open: boolean; spelling: Record<string, string> };

export interface RuleSet {
  rules: Rule[];
  overrides: Override[];
  domains: Record<string, Domain>;
  /** How each word was first written. Rules are compared in lower case but shown as typed. */
  spelling: Record<string, string>;
  unread: Unread[];
  assumptions: string[];
}

export type Point = Record<string, number | string>;

export interface Finding {
  id: string;
  kind: 'conflict' | 'gap' | 'dead' | 'redundant';
  field: string;
  ruleIds: string[];
  /** A concrete case that proves the finding. Absent only for a rule that can never apply. */
  example?: Point;
  /** Every affected region, in words. */
  regions: string[];
  /** True when the finding exists only at an exact boundary value. */
  boundary: boolean;
}

export interface TestCase { field: string; input: Point; expected: string | null; why: string; ruleIds: string[] }

export interface Analysis {
  findings: Finding[];
  tests: TestCase[];
  /** Result fields that were not checked, with the reason. */
  skipped: { field: string; reason: string }[];
  casesChecked: number;
}
