# Loophole privacy policy

Loophole is a Forge app that runs entirely on Atlassian's platform ("Runs on Atlassian"). It has no servers of its own and sends nothing outside Atlassian.

## What it reads

When a person opens the Loophole panel or asks the Loophole agent, the app reads, as that person, the Jira work item, its linked work items and the Confluence pages they link to. It can only read what that person can already see.

## What it stores

When someone settles a question, the decision is saved as a property on that Jira work item, inside Jira. It holds the rule text and the Atlassian account ID of the person who decided. Nothing is stored anywhere else. Deleting the work item removes it, and "Undo last decision" in the panel removes the latest one.

## Logs

App logs contain counts only (for example how many pages were read), never the content of work items or pages.

## Contact

Open an issue at https://github.com/adityapram10-apk/loophole/issues.
