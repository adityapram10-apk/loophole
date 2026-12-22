# Loophole

**Find the loophole in your spec before your code does.**

![Loophole panel on a Jira work item, showing four open questions](docs/panel.jpg)

[Watch the two-minute demo](https://youtu.be/Vwbztda3AyU) · [Test it in five minutes](JUDGES.md)

Loophole is an Atlassian Forge app. It reads the business rules written on a Jira work item, its linked work items and its linked Confluence pages, and finds every case where two rules contradict each other or where nobody decided the answer. Each finding comes with a concrete case that proves it.

Take these four rules, which look fine:

```
If order total is over $100, then shipping is free
If order total is under $100 and customer is a member, then shipping is $5
If order total is under $100 and customer is not a member, then shipping is $10
If destination is Alaska or Hawaii, then shipping is $25
```

Loophole reports:

- A $120 order to Alaska: free, or $25? Two rules disagree.
- A $100 order: nobody decided. The rules say "over" and "under", never "exactly".

Someone picks the answer in the panel, and Loophole writes the boundary test cases.

![Boundary test cases, with undecided cases marked](docs/test-cases.jpg)

## What is in it

| Where | What it does |
| --- | --- |
| Jira work item panel | Shows the open questions, lets a person decide each one, lists test cases, and posts either as a comment |
| Rovo agent | Answers questions about the rules, and rewrites prose into checkable rules for you to confirm |
| `rovo:mcp` tools | Let a coding agent ask for contradictions and test cases before it writes code |
| `rovo:skill` | Tells agents to stop and ask when a rule is undecided |
| Teamwork Graph | Finds the policy pages that a linked spec page points to |

## How it works

```mermaid
flowchart LR
  J[Jira work item and links] --> R[Rule reader]
  C[Confluence pages] --> R
  T[Teamwork Graph] --> C
  R --> E[Case engine]
  E --> P[Jira panel]
  E --> A[Rovo agent]
  E --> M[MCP tools]
  P -- decisions --> J
```

The engine splits every condition at the values the rules mention. Within one slice no rule can tell two values apart, so checking one value per slice checks them all. That makes the search exhaustive over the rules that were read, not a sample. No language model takes part in deciding whether rules conflict.

It also says what it did not check. Lines it cannot read, pages you cannot open, and rule sets with more than 60,000 distinct cases are listed, and are never reported as clean.

## Privacy

Everything is read as the current user, so Loophole shows only what that person can already see. Decisions are saved on the Jira work item itself. The app has no external servers and sends nothing outside Atlassian.

## Writing rules

- `If <condition> and <condition>, then <result> is <value>`
- `Otherwise, <result> is <value>`
- `Destination can be US, Canada or Mexico` closes a list of values
- `Order total can be from $0 to $5000` sets a range
- `Rule 2 overrides rule 1` settles a conflict in writing
- A table is read as rules when its first column starts with "If" or its last with "Then"

Comparisons can be written as words or symbols: `over`, `at least`, `greater than or equal to`, `>=`, `50 or more`, `65+`, `50k`.

Brackets and times of day are not supported, and English is the only language it reads.

## Develop

Needs Node 24.22 or later and the Forge CLI.

```
npm install
npm test
npm run typecheck
forge register
forge deploy
forge install
```

The tests compare the engine with a separate brute-force evaluator on 2,000 random rule sets.

## License

MIT
