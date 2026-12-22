import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, ButtonGroup, CodeBlock, DynamicTable, Heading, Inline, Label, Link, List, ListItem, LoadingButton, Lozenge, SectionMessage, Spinner, Stack,
  Strong, Tab, TabList, TabPanel, Tabs, Text, TextArea, xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import type { View } from '../forge/report';
import { SAMPLE } from '../sample';

type Reply<T> = { ok: true; data: T } | { ok: false; error: string };
type Finding = View['findings'][number];

const card = xcss({ borderColor: 'color.border', borderWidth: 'border.width', borderStyle: 'solid', borderRadius: 'border.radius', padding: 'space.200' });
const full = xcss({ width: '100%' });

async function call<T>(name: string, payload?: Record<string, unknown>): Promise<Reply<T>> {
  try { return (await invoke(name, payload)) as Reply<T>; } catch { return { ok: false, error: 'Jira did not answer. Try again.' }; }
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const isOpen = (f: Finding) => f.kind === 'conflict' || f.kind === 'gap';

const RuleLine = ({ v, id }: { v: View; id: string }) => {
  const r = v.rules.find((x) => x.id === id)!;
  return (
    <Stack space="space.025">
      <Text>{r.text}</Text>
      <Text size="small" color="color.text.subtlest">{r.url ? <Link href={r.url} openNewTab>{r.source}</Link> : r.source}</Text>
    </Stack>
  );
};

function Question({ v, f, busy, decide }: { v: View; f: Finding; busy: boolean; decide?: (answer: object) => void }) {
  const rule = (id: string) => { const r = v.rules.find((x) => x.id === id)!; return { source: r.source, text: r.text }; };
  return (
    <Box xcss={card}>
      <Stack space="space.150">
        <Stack space="space.075" alignInline="start">
          <Lozenge appearance={f.kind === 'conflict' ? 'removed' : isOpen(f) ? 'moved' : 'default'}>{{ conflict: 'Contradiction', gap: 'Undecided', dead: 'No effect', redundant: 'Repeated' }[f.kind]}</Lozenge>
          <Heading size="small">{f.headline}</Heading>
        </Stack>
        {f.caseText && !(f.kind === 'gap' && f.boundary) ? <Text>For example, <Strong>{f.caseText}</Strong></Text> : null}
        {f.ruleIds.map((id) => (
          <Inline key={id} space="space.200" alignBlock="center" spread="space-between">
            <RuleLine v={v} id={id} />
            {f.kind === 'conflict' && decide ? (
              <Button isDisabled={busy} onClick={() => decide({ kind: 'conflict', winner: rule(id), loser: rule(f.ruleIds.find((x) => x !== id)!) })}>This one wins</Button>
            ) : null}
          </Inline>
        ))}
        {isOpen(f) && !f.boundary && f.regions.length ? (
          <Text size="small" color="color.text.subtle">Affects every case where {f.regions.slice(0, 3).join('; or ')}{f.regions.length > 3 ? `; and ${plural(f.regions.length - 3, 'more range')}` : ''}.</Text>
        ) : null}
        {f.kind === 'gap' && decide ? (
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Text>{`Here, ${f.field} is`}</Text>
            <ButtonGroup label={`Decide ${f.field}`}>
              {f.choices.slice(0, 6).map((c) => <Button key={c} isDisabled={busy} onClick={() => decide({ kind: 'gap', field: f.field, caseText: f.caseText, value: c })}>{c}</Button>)}
            </ButtonGroup>
          </Inline>
        ) : null}
      </Stack>
    </Box>
  );
}

function NotChecked({ v }: { v: View }) {
  const items = [
    ...v.unread.map((u) => `"${u.text}" in ${u.source}: ${u.reason}`),
    ...v.notRead.map((n) => `${n.title}: ${n.reason}`),
    ...v.skipped.map((s) => `${s.field}: ${s.reason}`),
  ];
  if (!items.length) return null;
  return (
    <SectionMessage appearance="warning" title={`${plural(items.length, 'thing')} could not be checked`}>
      <List type="unordered">{items.map((t, i) => <ListItem key={i}>{t}</ListItem>)}</List>
    </SectionMessage>
  );
}

function Summary({ v }: { v: View }) {
  if (!v.rules.length) {
    return (
      <Stack space="space.050">
        <Heading size="medium">No rules could be read</Heading>
        <Text color="color.text.subtle">Nothing was checked. Write each rule as: If order total is over $100, then shipping is free</Text>
      </Stack>
    );
  }
  const open = v.findings.filter(isOpen).length, partial = v.unread.length + v.notRead.length + v.skipped.length > 0;
  return (
    <Stack space="space.050">
      <Heading size="medium">{open ? plural(open, 'open question') : partial ? 'No loopholes in what could be read' : 'No loopholes found'}</Heading>
      <Text color="color.text.subtle">{`${plural(v.rules.length, 'rule')}, ${plural(v.casesChecked, 'distinct case')}, every one checked.`}</Text>
      <Text size="small" color="color.text.subtlest">{`Read: ${v.sources.slice(0, 4).map((s) => `${s.title} (${s.rules ? plural(s.rules, 'rule') : 'no rules found'})`).join(', ')}${v.sources.length > 4 ? `, and ${v.sources.length - 4} more` : ''}`}</Text>
    </Stack>
  );
}

const Tests = ({ v }: { v: View }) => (
  <DynamicTable
    head={{ cells: ['Given', 'Expect', 'Why'].map((c) => ({ key: c, content: c })) }}
    rowsPerPage={10}
    emptyView={<Text>No test cases yet.</Text>}
    rows={v.tests.map((t, i) => ({ key: String(i), cells: [
      { key: 'g', content: t.caseText },
      { key: 'e', content: t.expected === null ? <Lozenge appearance="moved">Undecided</Lozenge> : `${t.field}: ${t.expected}` },
      { key: 'w', content: t.why },
    ] }))}
  />
);

const Findings = ({ v, busy, decide }: { v: View; busy: boolean; decide?: (a: object) => void }) => (
  <Stack space="space.150">
    {v.findings.map((f) => <Question key={`${f.kind}${f.field}${f.caseText}${f.ruleIds.join()}`} v={v} f={f} busy={busy} decide={decide} />)}
    <NotChecked v={v} />
  </Stack>
);

const Sources = ({ v }: { v: View }) => (
  <Stack space="space.200">
    <Stack space="space.100">
      <Heading size="small">Rules</Heading>
      {v.rules.map((r) => <RuleLine key={r.id} v={v} id={r.id} />)}
    </Stack>
    <Stack space="space.100">
      <Heading size="small">Read from</Heading>
      <List type="unordered">
        {v.sources.map((s, i) => <ListItem key={i}>{s.url ? <Link href={s.url} openNewTab>{s.title}</Link> : s.title}{` (${plural(s.rules, 'rule')})`}</ListItem>)}
      </List>
    </Stack>
    {v.assumptions.length ? (
      <Stack space="space.100">
        <Heading size="small">Assumed</Heading>
        <List type="unordered">{v.assumptions.map((a) => <ListItem key={a}>{a}</ListItem>)}</List>
      </Stack>
    ) : null}
  </Stack>
);

function Draft() {
  const [text, setText] = useState(SAMPLE);
  const [result, setResult] = useState<Reply<View> | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => { setBusy(true); setResult(await call<View>('checkText', { text })); setBusy(false); };
  return (
    <Box xcss={full}>
    <Stack space="space.200">
      <Stack space="space.050">
        <Label labelFor="draft">Rules, one per line</Label>
        <TextArea id="draft" name="draft" defaultValue={SAMPLE} minimumRows={7} onChange={(e) => setText(e.target.value)} />
      </Stack>
      <ButtonGroup><LoadingButton appearance="primary" isLoading={busy} onClick={run}>Check these rules</LoadingButton></ButtonGroup>
      {result && !result.ok ? <SectionMessage appearance="error"><Text>{result.error}</Text></SectionMessage> : null}
      {result?.ok ? <><Summary v={result.data} /><Findings v={result.data} busy={busy} />{result.data.rules.length ? <Tests v={result.data} /> : null}</> : null}
    </Stack>
    </Box>
  );
}

const Empty = ({ v }: { v: View }) => (
  <Stack space="space.200">
    <Heading size="medium">No rules found yet</Heading>
    <Text>Write rules in the description, a linked work item or a linked Confluence page, one per line:</Text>
    <CodeBlock language="text" text={SAMPLE} />
    <NotChecked v={v} />
  </Stack>
);

function App() {
  const [v, setV] = useState<View | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(true);

  const act = useCallback(async (name: string, payload?: Record<string, unknown>) => {
    setBusy(true); setError(''); setNote('');
    const r = await call<View>(name, payload);
    if (r.ok) setV(r.data); else setError(r.error);
    setBusy(false);
  }, []);
  const post = async (what: string) => {
    setBusy(true); setError(''); setNote('');
    const r = await call<void>('post', { what });
    if (r.ok) setNote('Comment added. Reload the page to see it.'); else setError(r.error);
    setBusy(false);
  };
  useEffect(() => { void act('check'); }, [act]);

  const message = error ? <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>
    : note ? <SectionMessage appearance="success"><Text>{note}</Text></SectionMessage> : null;
  if (!v) return busy ? <Spinner label="Reading the rules" /> : <Stack space="space.150">{message}<ButtonGroup><Button onClick={() => act('check')}>Try again</Button></ButtonGroup></Stack>;

  const open = v.findings.some(isOpen);
  return (
    <Stack space="space.200">
      {v.rules.length ? <Summary v={v} /> : <Empty v={v} />}
      {message}
      {v.staleDecisions ? <SectionMessage appearance="warning"><Text>{`${plural(v.staleDecisions, 'earlier decision')} no longer applies because a rule was edited.`}</Text></SectionMessage> : null}
      {v.rules.length ? (
        <ButtonGroup label="Actions">
          {open ? <Button isDisabled={busy} onClick={() => post('questions')}>Post questions</Button> : null}
          <Button isDisabled={busy} onClick={() => post('tests')}>Post test cases</Button>
          {v.decisions ? <Button isDisabled={busy} onClick={() => act('undo')}>Undo decision</Button> : null}
          <Button appearance="subtle" isDisabled={busy} onClick={() => act('check')}>Check again</Button>
        </ButtonGroup>
      ) : <ButtonGroup><Button isDisabled={busy} onClick={() => act('check')}>Check again</Button></ButtonGroup>}
      <Tabs id="loophole">
        <TabList><Tab>Questions</Tab><Tab>Test cases</Tab><Tab>Rules</Tab><Tab>Try a draft</Tab></TabList>
        <TabPanel>{v.findings.length ? <Findings v={v} busy={busy} decide={(answer) => void act('decide', { answer })} /> : <Stack space="space.150"><Text>{v.rules.length ? 'Every case these rules describe has exactly one answer.' : 'Questions appear here once there are rules to check.'}</Text>{v.rules.length ? <NotChecked v={v} /> : null}</Stack>}</TabPanel>
        <TabPanel><Tests v={v} /></TabPanel>
        <TabPanel><Sources v={v} /></TabPanel>
        <TabPanel><Draft /></TabPanel>
      </Tabs>
    </Stack>
  );
}

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
