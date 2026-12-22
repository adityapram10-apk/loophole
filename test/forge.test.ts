import { beforeEach, describe, expect, it, vi } from 'vitest';

type Res = { status: number; body: unknown };
const jira = new Map<string, Res>(), wiki = new Map<string, Res>();
const sent: { path: string; method: string; body: unknown }[] = [];
let graphReply: ((q: string) => unknown) | null = null;
const reply = (r: Res | undefined) => { const x = r ?? { status: 404, body: {} }; return { ok: x.status < 300, status: x.status, json: async () => x.body }; };

vi.mock('@forge/api', () => ({
  route: (s: TemplateStringsArray, ...v: unknown[]) => s.reduce((a, c, i) => a + c + (i < v.length ? encodeURIComponent(String(v[i])) : ''), ''),
  default: { asUser: () => ({
    requestJira: async (path: string, o: { method?: string; body?: string } = {}) => {
      const p = path.split('?')[0]!;
      if (o.method) {
        const body = JSON.parse(o.body ?? 'null') as unknown;
        sent.push({ path: p, method: o.method, body });
        const forced = jira.get(`${o.method} ${p}`);
        if (forced) return reply(forced);
        if (o.method === 'PUT') jira.set(p, { status: 200, body: { value: body } });
        return reply({ status: 201, body: {} });
      }
      return reply(jira.get(p));
    },
    requestConfluence: async (path: string) => reply(wiki.get(path.split('?')[0]!)),
    requestTeamworkGraph: async (q: string, _v: unknown, op?: string) => { if (!op || !q.startsWith(`query ${op}(`)) return reply({ status: 200, body: { data: null, errors: [{ message: 'You must set an operation name' }] } }); if (!graphReply) throw new Error('no graph'); return reply({ status: 200, body: graphReply(q) }); },
  }) },
}));

import { checkIssue, checkText, postComment, saveDecision, undoDecision } from '../src/forge/service';
import { adfToText, type AdfNode } from '../src/forge/adf';
import { pageLinks } from '../src/forge/context';
import { checkWorkItem } from '../src/index';
import { SAMPLE } from '../src/sample';

const SITE = { cloudId: 'c1', siteUrl: 'https://acme.atlassian.net' };
const adf = (...lines: string[]): AdfNode => ({ type: 'doc', content: lines.map((t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })) });
const issue = (id: string, key: string, description: AdfNode | null, fields: object = {}) => {
  const body = { id, key, fields: { summary: key, description, issuelinks: [], ...fields }, names: {} };
  for (const k of [id, key]) jira.set(`/rest/api/3/issue/${k}`, { status: 200, body });
  jira.set(`/rest/api/3/issue/${key}/remotelink`, { status: 200, body: [] });
};
const page = (id: string, title: string, body: AdfNode) => wiki.set(`/wiki/api/v2/pages/${id}`, { status: 200, body: { title, body: { atlas_doc_format: { value: JSON.stringify(body) } } } });

beforeEach(() => { jira.clear(); wiki.clear(); sent.length = 0; graphReply = null; });

describe('gathering rules', () => {
  it('finds a ticket that contradicts a linked Confluence policy', async () => {
    issue('1', 'SHOP-1', adf('If order total is at least $100, shipping is free', 'Otherwise, shipping is $10'));
    jira.set('/rest/api/3/issue/SHOP-1/remotelink', { status: 200, body: [{ object: { url: 'https://acme.atlassian.net/wiki/spaces/P/pages/77/Policy' } }] });
    page('77', 'Shipping policy', adf('If destination is Alaska or Hawaii, shipping is $25'));
    const v = await checkIssue('SHOP-1', SITE);
    expect(v.findings).toHaveLength(1);
    expect(v.findings[0]).toMatchObject({ kind: 'conflict', caseText: 'order total: $100, destination: Alaska' });
    expect(v.rules.map((r) => r.source)).toContain('Shipping policy');
    expect(v.usedGraph).toBe(false);
  });
  it('follows Teamwork Graph to a policy page two steps away', async () => {
    issue('1', 'SHOP-1', adf('If age is at least 18, entry is allowed', 'Otherwise, entry is denied'));
    jira.set('/rest/api/3/issue/SHOP-1/remotelink', { status: 200, body: [{ object: { url: 'https://acme.atlassian.net/wiki/spaces/P/pages/77/Spec' } }] });
    page('77', 'Spec', adf('See the policy.'));
    page('88', 'Policy', adf('If guest is banned, entry is denied'));
    graphReply = (q) => ({ data: { result: { edges: q.includes('confluencePageLinked') ? [{ node: { id: 'ari:cloud:confluence:c1:page/88' } }] : [] } } });
    const v = await checkIssue('SHOP-1', SITE);
    expect(v.usedGraph).toBe(true);
    expect(v.findings).toMatchObject([{ kind: 'conflict' }]);
  });
  it('retries Teamwork Graph when Atlassian says to try again', async () => {
    issue('1', 'SHOP-1', adf('If age is at least 18, entry is allowed', 'Otherwise, entry is denied'));
    jira.set('/rest/api/3/issue/SHOP-1/remotelink', { status: 200, body: [{ object: { url: 'https://acme.atlassian.net/wiki/spaces/P/pages/77/Spec' } }] });
    page('77', 'Spec', adf('See the policy.'));
    page('88', 'Policy', adf('If guest is banned, entry is denied'));
    let calls = 0;
    graphReply = () => (++calls === 1 ? { data: null, errors: [{ message: 'Permission checks are temporarily unavailable. Please retry after a short delay.' }] } : { data: { result: { edges: [{ node: { id: 'ari:cloud:confluence:c1:page/88' } }] } } });
    const v = await checkIssue('SHOP-1', SITE);
    expect(calls).toBe(2);
    expect(v.findings).toMatchObject([{ kind: 'conflict' }]);
  });
  it('says which pages it could not read instead of reporting a clean result', async () => {
    issue('1', 'SHOP-1', adf('If age is at least 18, entry is allowed', 'Otherwise, entry is denied'));
    jira.set('/rest/api/3/issue/SHOP-1/remotelink', { status: 200, body: [{ object: { url: 'https://acme.atlassian.net/wiki/spaces/P/pages/99/Secret' } }] });
    const r = await checkWorkItem({ issueKey: 'shop-1', context: { cloudId: 'c1', jira: { url: 'https://acme.atlassian.net/browse/SHOP-1' } } });
    expect(r).toMatchObject({ ok: true, data: { status: 'NO_LOOPHOLES_IN_WHAT_WAS_READ', notChecked: { sources: [{ title: 'A linked Confluence page' }] } } });
  });
  it('only follows page links on the same site', () => {
    expect(pageLinks(['https://evil.example/wiki/spaces/P/pages/1/x', 'https://acme.atlassian.net/wiki/spaces/P/pages/2/x', 'not a url', 'https://acme.atlassian.net/wiki/pages/viewpage.action?pageId=3'], SITE.siteUrl)).toEqual({ ids: ['2', '3'], unknown: ['evil.example'] });
  });
  it('reads the short link that the Confluence copy button gives', () => {
    expect(pageLinks(['https://acme.atlassian.net/wiki/x/D4AB?atlOrigin=abc'], SITE.siteUrl).ids).toEqual(['98319']);
    for (const id of [1n, 131073n, 65999n, 4259841n, 16711935n, 99999999999n, 4194303999n]) {
      const bytes: number[] = [];
      for (let n = id; n > 0n; n /= 256n) bytes.push(Number(n % 256n));
      while (bytes.length < 8) bytes.push(0);
      const code = Buffer.from(bytes).toString('base64').replace(/=+$/, '').replace(/A+$/, '').replace(/\//g, '-').replace(/\+/g, '_');
      expect(pageLinks([`https://acme.atlassian.net/wiki/x/${code}`], SITE.siteUrl).ids).toEqual([String(id)]);
    }
  });
  it('reports a Confluence link it cannot resolve', async () => {
    issue('1', 'SHOP-1', { type: 'doc', content: [...adf('If age is at least 18, entry is allowed', 'Otherwise, entry is denied').content!, { type: 'paragraph', content: [{ type: 'inlineCard', attrs: { url: 'https://acme.atlassian.net/wiki/display/P/Policy' } }] }] });
    expect((await checkIssue('SHOP-1', SITE)).notRead).toMatchObject([{ reason: 'it does not lead to a page Loophole can open' }]);
  });
  it.each(['', 'SHOP', '../admin', 'SHOP-1/../../x'])('refuses a bad key: %s', async (k) => {
    await expect(checkIssue(k, SITE)).rejects.toThrow('not a Jira work item key');
  });
  it('reads a decision table, and leaves other tables alone', () => {
    const row = (type: string, ...c: string[]): AdfNode => ({ type: 'tableRow', content: c.map((t) => ({ type, content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] })) });
    const rules: AdfNode = { type: 'doc', content: [{ type: 'table', content: [row('tableHeader', 'If order total', 'Member', 'Then shipping'), row('tableCell', '>= $100', 'any', 'free'), row('tableCell', '< $100', 'yes', '$5'), row('tableCell', 'any', 'any', '$10')] }] };
    expect(adfToText(rules).split('\n')).toEqual(['If order total is >= $100 then shipping is free', 'If order total is < $100 and Member is yes then shipping is $5', 'Otherwise, shipping is $10']);
    expect(checkText(adfToText(rules)).findings).toEqual([]);
    const team: AdfNode = { type: 'doc', content: [{ type: 'table', content: [row('tableHeader', 'Name', 'Role'), row('tableCell', 'Ana', 'PM')] }] };
    expect(adfToText(team)).toBe('');
  });
});

describe('decisions', () => {
  const setup = () => issue('1', 'SHOP-1', adf(...SAMPLE.split('\n')));

  it('the sample goes from open questions to none by answering them', async () => {
    setup();
    let v = await checkIssue('SHOP-1', SITE);
    expect(v.findings.filter((f) => f.kind === 'conflict')).toHaveLength(3);
    expect(v.findings.filter((f) => f.kind === 'gap')).toMatchObject([{ boundary: true }]);
    for (let i = 0; i < 10; i++) {
      const f = v.findings.find((x) => x.kind === 'conflict' || x.kind === 'gap');
      if (!f) break;
      const rule = (id: string) => { const r = v.rules.find((x) => x.id === id)!; return { source: r.source, text: r.text }; };
      v = await saveDecision('SHOP-1', f.kind === 'gap' ? { kind: 'gap', field: f.field, caseText: f.caseText, value: 'free' }
        : { kind: 'conflict', winner: rule(f.ruleIds[1]!), loser: rule(f.ruleIds[0]!) }, 'me', SITE);
    }
    expect(v.findings).toEqual([]);
    expect(v.decisions).toBe(4);
    expect(v.tests.every((t) => t.expected !== null)).toBe(true);
    v = await undoDecision('SHOP-1', SITE);
    expect(v.findings.length).toBeGreaterThan(0);
  });
  it('refuses an answer about rules that were edited meanwhile', async () => {
    setup();
    await expect(saveDecision('SHOP-1', { kind: 'conflict', winner: { source: 'x', text: 'old' }, loser: { source: 'x', text: 'older' } }, 'me', SITE)).rejects.toThrow('rules changed');
    expect(sent).toEqual([]);
  });
  it('drops a decision when its rule is edited, and says so', async () => {
    setup();
    const v = await checkIssue('SHOP-1', SITE), f = v.findings.find((x) => x.kind === 'conflict' && x.ruleIds.includes('R1'))!;
    const rule = (id: string) => { const r = v.rules.find((x) => x.id === id)!; return { source: r.source, text: r.text }; };
    await saveDecision('SHOP-1', { kind: 'conflict', winner: rule(f.ruleIds[1]!), loser: rule(f.ruleIds[0]!) }, 'me', SITE);
    issue('1', 'SHOP-1', adf(...SAMPLE.replace('over $100', 'over $150').split('\n')));
    const after = await checkIssue('SHOP-1', SITE);
    expect(after.staleDecisions).toBe(1);
    expect(after.findings.some((x) => x.kind === 'conflict')).toBe(true);
  });
  it('passes on a missing edit permission', async () => {
    setup();
    jira.set('PUT /rest/api/3/issue/SHOP-1/properties/loophole-decisions', { status: 403, body: {} });
    const f = (await checkIssue('SHOP-1', SITE)).findings.find((x) => x.kind === 'gap')!;
    await expect(saveDecision('SHOP-1', { kind: 'gap', field: f.field, caseText: f.caseText, value: 'free' }, 'me', SITE)).rejects.toThrow('permission to edit');
  });
  it('ignores damaged saved data', async () => {
    setup();
    jira.set('/rest/api/3/issue/SHOP-1/properties/loophole-decisions', { status: 200, body: { value: { items: [null, { type: 'wins' }, 5] } } });
    expect((await checkIssue('SHOP-1', SITE)).decisions).toBe(0);
  });
});

it('writes a narrow rule for a gap, not a blanket "otherwise"', async () => {
  issue('1', 'SHOP-1', adf(...SAMPLE.split('\n')));
  const f = (await checkIssue('SHOP-1', SITE)).findings.find((x) => x.kind === 'gap')!;
  const v = await saveDecision('SHOP-1', { kind: 'gap', field: f.field, caseText: f.caseText, value: 'free' }, 'me', SITE);
  expect(v.rules.at(-1)!.text).toBe('If order total is exactly $100 and destination is not Alaska or Hawaii, then shipping is free');
  expect(v.findings.some((x) => x.kind === 'gap')).toBe(false);
});

it('shows words as they were typed and asks about the first rules first', async () => {
  issue('1', 'SHOP-1', adf(...SAMPLE.split('\n')));
  const v = await checkIssue('SHOP-1', SITE);
  expect(v.findings[0]).toMatchObject({ headline: 'Is shipping free or $25? Two rules disagree.', ruleIds: ['R1', 'R4'] });
  expect(v.findings[0]!.caseText).toContain('destination: Alaska');
  expect(v.tests.some((t) => t.caseText.endsWith('destination: not Alaska or Hawaii'))).toBe(true);
  expect(checkText('If country is US, currency is USD\nIf country is us, currency is EUR').findings[0]).toMatchObject({ headline: 'Is currency USD or EUR? Two rules disagree.', caseText: 'country: US' });
});

describe('comments', () => {
  it('posts valid documents with no empty text nodes', async () => {
    issue('1', 'SHOP-1', adf(...SAMPLE.split('\n')));
    await postComment('SHOP-1', 'questions', SITE);
    await postComment('SHOP-1', 'tests', SITE);
    expect(sent).toHaveLength(2);
    expect(JSON.stringify(sent)).not.toContain('"text":""');
    expect(JSON.stringify(sent[1])).toContain('UNDECIDED');
    await expect(postComment('SHOP-1', 'other', SITE)).rejects.toThrow('Choose what to post');
  });
});
