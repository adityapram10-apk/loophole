# Testing Loophole in five minutes

## 1. Install

Open the installation link from the submission, pick your Atlassian site, and install. Jira is required. Add Confluence too if you want the app to read linked pages.

## 2. Fastest check: no data needed

1. Open any Jira work item.
2. Click the **Apps** button under the title (four squares and a plus), then **Loophole**.
3. Open the **Try a draft** tab. It comes filled with four shipping rules. Click **Check these rules**.

You should see 4 open questions: three contradictions and one case nobody decided, each with a concrete example.

## 3. The full flow: a ticket against a Confluence policy

1. In Confluence, publish a page called `Shipping policy` containing this line:
   ```
   If destination is Alaska or Hawaii, then shipping is $25
   ```
2. In Jira, create a work item with this description, then paste the page link on the last line:
   ```
   If order total is over $100, then shipping is free
   If order total is under $100 and customer is a member, then shipping is $5
   If order total is under $100 and customer is not a member, then shipping is $10
   ```
3. Open the Loophole panel on that work item.

Expected result: **4 open questions** from 4 rules and 2 sources. For example, a $120 order to Alaska is both free and $25, and an order of exactly $100 has no answer because the rules say "over" and "under" but never "exactly".

Then try:

- **This one wins** or a price button: the decision is saved on the work item, and the check runs again.
- **Undo decision** removes the latest one.
- **Test cases** tab: boundary tests with expected results. Cases still undecided are marked.
- **Post questions** or **Post test cases**: adds them to the work item as a Jira comment.

## 4. Rovo agent

On a site with Rovo, open **Ask Rovo**, choose the **Loophole** agent and ask:

```
Check the rules on <your work item key>. Which cases did we forget to decide?
```

## What it does not do

- It reads controlled English: `If <condition>, then <result> is <value>`, `Otherwise, ...`, decision tables. Lines it cannot read are listed under "could not be checked", never ignored.
- No language model decides whether rules conflict. The engine checks every distinct case, and above 60,000 cases it reports the result as not checked instead of clean.
- Everything runs as the current user on Atlassian's platform. Nothing leaves Atlassian.
