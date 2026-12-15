export interface AdfNode { type?: string; text?: string; attrs?: Record<string, unknown>; marks?: { type?: string; attrs?: Record<string, unknown> }[]; content?: AdfNode[] }

const BLOCKS = new Set(['paragraph', 'heading', 'listItem', 'tableRow', 'codeBlock', 'taskItem', 'decisionItem', 'blockquote', 'panel', 'rule']);
const ANY = /^(?:|-|–|—|any|all|n\/a|\*)$/i;

const inline = (n: AdfNode): string => {
  if (n.type === 'text') return n.text ?? '';
  if (n.type === 'hardBreak') return '\n';
  if (n.type === 'mention' || n.type === 'status' || n.type === 'emoji') return String(n.attrs?.text ?? '');
  return (n.content ?? []).map(inline).join(n.type === 'tableCell' || n.type === 'tableHeader' ? ' ' : '');
};

/** Turns a Jira or Confluence document into one rule per line, including decision tables. */
export function adfToText(doc: AdfNode | null | undefined): string {
  const lines: string[] = [];
  let before = '';
  const walk = (n: AdfNode, depth: number) => {
    if (depth > 60) return;
    if (n.type === 'table') { lines.push(...tableRules(n, before)); return; }
    const kids = n.content ?? [];
    const leaf = BLOCKS.has(n.type ?? '') && kids.every((k) => !BLOCKS.has(k.type ?? '') && !['bulletList', 'orderedList', 'table', 'taskList'].includes(k.type ?? ''));
    if (leaf) {
      const text = inline(n);
      if (text.trim()) { before = text; lines.push(...text.split('\n')); }
      return;
    }
    kids.forEach((k) => walk(k, depth + 1));
  };
  if (doc) walk(doc, 0);
  return lines.join('\n');
}

/**
 * Reads a table as rules only when it says it is one: "When"/"If" opens the
 * first column, "Then" opens the last, or the line above mentions rules.
 */
function tableRules(table: AdfNode, before: string): string[] {
  const rows = (table.content ?? []).map((r) => (r.content ?? []).map((c) => inline(c).replace(/\s+/g, ' ').trim()));
  const head = rows[0] ?? [], last = head.length - 1;
  const marked = /^(?:if|when)\b/i.test(head[0] ?? '') || /^then\b/i.test(head[last] ?? '') || /\b(?:rules?|decision table)\b/i.test(before);
  if (rows.length < 2 || last < 1 || !marked || rows.some((r) => r.length !== head.length)) return [];
  const names = head.map((h) => h.replace(/^(?:if|when|then)\s+/i, ''));
  return rows.slice(1).filter((r) => r[last]).map((r) => {
    const conds = r.slice(0, last).map((c, i) => (ANY.test(c) ? '' : `${names[i]} is ${c}`)).filter(Boolean);
    const result = `${names[last]} is ${r[last]}`;
    return conds.length ? `If ${conds.join(' and ')} then ${result}` : `Otherwise, ${result}`;
  });
}

/** Every link in a document, including smart links. */
export function adfLinks(doc: AdfNode | null | undefined): string[] {
  const out = new Set<string>();
  const walk = (n: AdfNode, depth: number) => {
    if (depth > 60) return;
    for (const u of [n.attrs?.url, ...(n.marks ?? []).map((m) => m.attrs?.href)]) if (typeof u === 'string') out.add(u);
    (n.content ?? []).forEach((k) => walk(k, depth + 1));
  };
  if (doc) walk(doc, 0);
  return [...out];
}

export const p = (...parts: (string | AdfNode)[]): AdfNode => ({ type: 'paragraph', content: parts.filter((x) => x !== '').map((x) => (typeof x === 'string' ? { type: 'text', text: x } : x)) });
export const bold = (text: string): AdfNode => ({ type: 'text', text, marks: [{ type: 'strong' }] });
export const h = (text: string): AdfNode => ({ type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text }] });
export const bullets = (items: AdfNode[]): AdfNode => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [i] })) });
export const table = (rows: string[][]): AdfNode => ({
  type: 'table',
  content: rows.map((r, i) => ({ type: 'tableRow', content: r.map((c) => ({ type: i ? 'tableCell' : 'tableHeader', content: [c ? p(c) : { type: 'paragraph' }] })) })),
});
export const doc = (...content: AdfNode[]) => ({ type: 'doc', version: 1, content });
