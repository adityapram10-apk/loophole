import Resolver from '@forge/resolver';
import { UserError } from './forge/context';
import { forAgent, testRows } from './forge/report';
import { checkIssue, checkText, postComment, saveDecision, undoDecision, type Answer, type Site } from './forge/service';

type Ctx = { cloudId?: string; siteUrl?: string; accountId?: string; extension?: { issue?: { key?: string } } };
const site = (c: Ctx | undefined): Site => ({ cloudId: c?.cloudId, siteUrl: c?.siteUrl ?? '' });

/** Errors cross to the caller as text. Anything unexpected is logged without user content. */
async function safely<T>(run: () => Promise<T> | T): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try { return { ok: true, data: await run() }; } catch (e) {
    if (e instanceof UserError) return { ok: false, error: e.message };
    console.error('loophole: unexpected error', e instanceof Error ? e.name : typeof e);
    return { ok: false, error: 'Something went wrong. Try again.' };
  }
}

const resolver = new Resolver();
// The work item always comes from the panel's own context, never from the page.
const key = (c: Ctx) => c.extension?.issue?.key ?? '';
resolver.define('check', ({ context }) => safely(() => checkIssue(key(context as Ctx), site(context as Ctx))));
resolver.define('checkText', ({ payload }) => safely(() => checkText((payload as { text?: unknown })?.text)));
resolver.define('decide', ({ payload, context }) => safely(() => saveDecision(key(context as Ctx), (payload as { answer: Answer })?.answer, (context as Ctx).accountId ?? '', site(context as Ctx))));
resolver.define('undo', ({ context }) => safely(() => undoDecision(key(context as Ctx), site(context as Ctx))));
resolver.define('post', ({ payload, context }) => safely(() => postComment(key(context as Ctx), (payload as { what?: unknown })?.what, site(context as Ctx))));
export const panel = resolver.getDefinitions();

interface ActionPayload { issueKey?: string; rules?: string; what?: string; context?: { cloudId?: string; jira?: { url?: string; issueKey?: string | number } } }
const actionKey = (a: ActionPayload) => String(a.issueKey || a.context?.jira?.issueKey || '').trim().toUpperCase();
const actionSite = (a: ActionPayload, c?: Ctx): Site => {
  let siteUrl = c?.siteUrl ?? '';
  try { if (!siteUrl && a.context?.jira?.url) siteUrl = new URL(a.context.jira.url).origin; } catch { /* keep it empty */ }
  return { cloudId: a.context?.cloudId ?? c?.cloudId, siteUrl };
};

export const checkWorkItem = (a: ActionPayload, c?: Ctx) => safely(async () => forAgent(await checkIssue(actionKey(a), actionSite(a, c))));
export const checkRules = (a: ActionPayload) => safely(() => forAgent(checkText(a.rules)));
export const getTestCases = (a: ActionPayload, c?: Ctx) => safely(async () => {
  const v = await checkIssue(actionKey(a), actionSite(a, c));
  const [head, ...rows] = testRows(v);
  return { workItem: v.key, columns: head, cases: rows, notChecked: forAgent(v).notChecked };
});
export const postToWorkItem = (a: ActionPayload, c?: Ctx) => safely(async () => { await postComment(actionKey(a), a.what, actionSite(a, c)); return 'Comment added.'; });
