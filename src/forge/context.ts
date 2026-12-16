import api, { route } from '@forge/api';
import type { SourceText } from '../engine/types';
import type { DecisionRecord } from '../engine/decisions';
import { adfLinks, adfToText, type AdfNode } from './adf';

export const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,40}-\d{1,12}$/;
const PROPERTY = 'loophole-decisions';
const MAX_ITEMS = 12, MAX_PAGES = 10;

/** An error whose message is safe and useful to show. */
export class UserError extends Error {}

export interface Gathered { key: string; summary: string; sources: SourceText[]; notRead: { title: string; reason: string }[]; usedGraph: boolean }

interface Issue { id: string; key: string; fields: Record<string, unknown>; names?: Record<string, string> }

async function readIssue(key: string): Promise<Issue> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${key}?expand=names`, { headers: { Accept: 'application/json' } });
  if (res.status === 401 || res.status === 403 || res.status === 404) throw new UserError(`${key} does not exist or you cannot see it.`);
  if (!res.ok) throw new UserError(`Jira could not return ${key} (status ${res.status}). Try again.`);
  return res.json() as Promise<Issue>;
}

async function siteFromJira(): Promise<string> {
  const res = await api.asUser().requestJira(route`/rest/api/3/serverInfo`, { headers: { Accept: 'application/json' } });
  if (!res.ok) return '';
  const { baseUrl } = (await res.json()) as { baseUrl?: string };
  try { return baseUrl ? new URL(baseUrl).origin : ''; } catch { return ''; }
}

const isAdf = (v: unknown): v is AdfNode => typeof v === 'object' && v !== null && (v as AdfNode).type === 'doc';

function issueDocs(issue: Issue): AdfNode[] {
  const criteria = Object.entries(issue.names ?? {}).filter(([, n]) => /acceptance criteria|business rules/i.test(n)).map(([id]) => issue.fields[id]);
  return [issue.fields.description, ...criteria].filter(isAdf);
}

const issueSource = (issue: Issue, site: string): SourceText => ({
  id: issue.key, title: `${issue.key}: ${String(issue.fields.summary ?? '')}`, url: site ? `${site}/browse/${issue.key}` : undefined,
  text: issueDocs(issue).map(adfToText).join('\n'),
});

/** Confluence's short "copy link" form (/wiki/x/D4AB) is the page id as little-endian bytes in base64. */
function shortLinkId(code: string): string | null {
  if (!/^[\w-]{1,16}$/.test(code)) return null;
  const bytes = Buffer.from(code.replace(/-/g, '/').replace(/_/g, '+').padEnd(Math.ceil(code.length / 4) * 4, 'A'), 'base64');
  const id = [...bytes].reduceRight((n, b) => n * 256n + BigInt(b), 0n);
  return id > 0n ? String(id) : null;
}

/** Page ids from links, but only for links that point at this site. A Confluence link with no readable id is returned in `unknown`, never dropped. */
export function pageLinks(urls: string[], site: string): { ids: string[]; unknown: string[] } {
  const ids = new Set<string>(), unknown = new Set<string>();
  const host = site ? new URL(site).host : '';
  for (const u of urls) {
    let url: URL;
    try { url = new URL(u, site || undefined); } catch { continue; }
    if (!url.pathname.startsWith('/wiki/')) continue;
    if (!host || url.host !== host) { unknown.add(url.host); continue; }
    const short = /^\/wiki\/x\/([^/]+)/.exec(url.pathname)?.[1];
    const id = /\/pages\/(?:edit-v2\/|edit\/)?(\d+)/.exec(url.pathname)?.[1] ?? url.searchParams.get('pageId') ?? (short ? shortLinkId(short) : null);
    if (id && /^\d+$/.test(id)) ids.add(id);
    else if (/\/(?:pages|x|display)\//.test(url.pathname)) unknown.add(url.pathname);
  }
  return { ids: [...ids], unknown: [...unknown] };
}

interface Edge { node?: { __typename?: string; id?: string } }
/** Teamwork Graph answers 200 even when a query fails, so only data without errors counts as an answer. */
async function graph(query: string, variables: Record<string, unknown>): Promise<Edge[] | null> {
  try {
    const operation = /^query (\w+)/.exec(query)?.[1];
    const res = await api.asUser().requestTeamworkGraph(query, variables, operation);
    const body = (await res.json()) as { data?: { result?: { edges?: Edge[] } | null }; errors?: { message?: string; extensions?: { classification?: string } }[] };
    const failed = body.errors?.[0];
    if (!res.ok || failed || !body.data?.result) {
      console.warn(`loophole: ${operation} failed, status=${res.status} ${failed?.extensions?.classification ?? ''} ${String(failed?.message ?? 'no data').slice(0, 200)}`);
      return null;
    }
    return body.data.result.edges ?? [];
  } catch (e) {
    console.warn(`loophole: graph request failed, ${e instanceof Error ? e.name : typeof e}`);
    return null;
  }
}
const tail = (edges: Edge[] | null) => (edges ?? []).flatMap((e) => /\/(\d+)$/.exec(e.node?.id ?? '')?.[1] ?? []);

/** The issue, the work items around it, and the Confluence pages they link to, read as the current user. */
export async function gather(key: string, cloudId: string | undefined, knownSite: string): Promise<Gathered> {
  if (!ISSUE_KEY.test(key)) throw new UserError('That is not a Jira work item key. Use one like SHOP-12.');
  const issue = await readIssue(key);
  const site = knownSite || (await siteFromJira());
  const notRead: Gathered['notRead'] = [];

  const links = (issue.fields.issuelinks ?? []) as { inwardIssue?: { id: string }; outwardIssue?: { id: string } }[];
  const related = new Set<string>(links.flatMap((l) => [l.inwardIssue?.id, l.outwardIssue?.id]).filter((x): x is string => Boolean(x)));
  const parent = (issue.fields.parent as { id?: string } | undefined)?.id;
  if (parent) related.add(parent);
  const fromGraph = cloudId ? await graph(
    `query loophole_related($id: ID!) { result: jiraWorkItemHierarchy(id: $id, kinds: [PARENT, BLOCKS, BLOCKED_BY, LINKED], first: 25) { edges { node { __typename ... on JiraWorkItem { id } } } } }`,
    { id: `ari:cloud:jira:${cloudId}:issue/${issue.id}` },
  ) : null;
  tail(fromGraph).forEach((id) => related.add(id));
  related.delete(issue.id);

  const ids = [...related];
  if (ids.length > MAX_ITEMS) notRead.push({ title: `${ids.length - MAX_ITEMS} more linked work items`, reason: `only the first ${MAX_ITEMS} are read` });
  const others = (await Promise.all(ids.slice(0, MAX_ITEMS).map((id) => readIssue(id).catch((e: unknown) => {
    notRead.push({ title: 'A linked work item', reason: e instanceof UserError ? 'you cannot see it' : 'it could not be loaded' });
    return null;
  })))).filter((x): x is Issue => x !== null);

  const remote = await api.asUser().requestJira(route`/rest/api/3/issue/${issue.key}/remotelink`, { headers: { Accept: 'application/json' } });
  const remoteUrls = remote.ok ? ((await remote.json()) as { object?: { url?: string } }[]).flatMap((l) => l.object?.url ?? []) : [];
  if (!remote.ok) notRead.push({ title: 'Linked Confluence pages', reason: `Jira returned status ${remote.status}` });
  const linked = pageLinks([...remoteUrls, ...[issue, ...others].flatMap((i) => issueDocs(i).flatMap(adfLinks))], site);
  linked.unknown.forEach((u) => notRead.push({ title: `A Confluence link (${u})`, reason: u.startsWith('/') ? 'it does not lead to a page Loophole can open' : 'it is on another site' }));
  const pages = new Set(linked.ids);

  // A spec page often points at the policy page that really owns the rule.
  let usedGraph = fromGraph !== null;
  if (cloudId) {
    const next = await Promise.all([...pages].slice(0, 5).map((id) => graph(
      `query loophole_pages($id: ID!) { result: confluencePageLinkedConfluencePages(id: $id, first: 10) { edges { node { __typename ... on ConfluencePage { id } } } } }`,
      { id: `ari:cloud:confluence:${cloudId}:page/${id}` },
    )));
    usedGraph ||= next.some((x) => x !== null);
    next.flatMap(tail).forEach((id) => pages.add(id));
  }
  const pageList = [...pages];
  if (pageList.length > MAX_PAGES) notRead.push({ title: `${pageList.length - MAX_PAGES} more Confluence pages`, reason: `only the first ${MAX_PAGES} are read` });
  const docs = await Promise.all(pageList.slice(0, MAX_PAGES).map((id) => readPage(id, site, notRead)));

  // Counts only, so a support log never holds anything a person wrote.
  console.log(`loophole: related=${others.length} links=${linked.ids.length} unknown=${linked.unknown.length} pages=${pageList.length} read=${docs.filter(Boolean).length} empty=${docs.filter((d) => d && !d.text.trim()).length} graph=${usedGraph}`);

  return {
    key: issue.key, summary: String(issue.fields.summary ?? ''), usedGraph, notRead,
    sources: [issueSource(issue, site), ...others.map((o) => issueSource(o, site)), ...docs.filter((d): d is SourceText => d !== null)],
  };
}

async function readPage(id: string, site: string, notRead: Gathered['notRead']): Promise<SourceText | null> {
  try {
    const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${id}?body-format=atlas_doc_format`, { headers: { Accept: 'application/json' } });
    if (!res.ok) {
      notRead.push({ title: 'A linked Confluence page', reason: res.status === 404 || res.status === 403 ? 'you cannot see it, or Loophole is not connected to Confluence' : `Confluence returned status ${res.status}` });
      return null;
    }
    const page = (await res.json()) as { title: string; body?: { atlas_doc_format?: { value?: string } } };
    return { id: `page-${id}`, title: page.title, url: site ? `${site}/wiki/pages/viewpage.action?pageId=${id}` : undefined, text: adfToText(JSON.parse(page.body?.atlas_doc_format?.value ?? '{}') as AdfNode) };
  } catch {
    notRead.push({ title: 'A linked Confluence page', reason: 'it could not be loaded' });
    return null;
  }
}

const str = (v: unknown, max = 600): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const ref = (v: unknown): boolean => typeof v === 'object' && v !== null && str((v as { sourceId?: unknown }).sourceId, 80) && str((v as { text?: unknown }).text);
export function isDecision(v: unknown): v is DecisionRecord {
  if (typeof v !== 'object' || v === null) return false;
  const d = v as Record<string, unknown>;
  if (!str(d.by, 200) || !str(d.at, 40)) return false;
  return d.type === 'rule' ? str(d.text) : d.type === 'wins' && ref(d.winner) && ref(d.loser);
}

export async function readDecisions(key: string): Promise<DecisionRecord[]> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${key}/properties/${PROPERTY}`, { headers: { Accept: 'application/json' } });
  if (res.status === 404) return [];
  if (!res.ok) throw new UserError('The saved decisions could not be loaded. Try again.');
  const { value } = (await res.json()) as { value?: { items?: unknown } };
  return Array.isArray(value?.items) ? value.items.filter(isDecision) : [];
}

/** Saved as the user on the work item itself, so Jira enforces who may change it. */
export async function writeDecisions(key: string, items: DecisionRecord[]): Promise<void> {
  const body = JSON.stringify({ items });
  if (body.length > 30_000) throw new UserError('This work item holds too many decisions. Move some of them into the written rules.');
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${key}/properties/${PROPERTY}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body });
  if (res.status === 401 || res.status === 403 || res.status === 404) throw new UserError('You need permission to edit this work item to save a decision.');
  if (!res.ok) throw new UserError(`Jira did not save the decision (status ${res.status}). Try again.`);
}

export async function addComment(key: string, body: unknown): Promise<void> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${key}/comment`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body }) });
  if (res.status === 401 || res.status === 403 || res.status === 404) throw new UserError('You need permission to comment on this work item.');
  if (!res.ok) throw new UserError(`Jira did not add the comment (status ${res.status}). Try again.`);
}
