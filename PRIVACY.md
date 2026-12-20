# Unknot privacy policy

_Last updated: 20 December 2026_

Unknot is an Atlassian Forge app for Jira. It runs entirely on Atlassian's Forge platform and makes **no
external network requests** and sends **no data to the app developer or any third party**.

## Data Unknot reads

When a user opens an Unknot screen or asks the Unknot Rovo agent / MCP tools a question, the app reads,
as the signed-in user and only for that request:

- Jira issues, issue links ("Blocks"), statuses, assignees and project names in the project being analysed
  (via Jira REST APIs).
- Atlassian user, team and goal relationships from Atlassian Teamwork Graph (via the Teamwork Graph API,
  using the `read:graph:*` scopes granted at install).
- The signed-in user's assigned Jira work items (only for the "my blocked work" tool).

## Data Unknot stores

- Short-lived report caches and cache entries for team/goal lookups are stored in **Forge hosted storage
  (Key-Value Store)** that belongs to the Atlassian site where the app is installed, and expire automatically
  (90 seconds for project reports, 30 minutes to 6 hours for Teamwork Graph lookups).
- A small marker is stored so that the automatic link guard does not post the same comment twice for the
  same link event.

## Data Unknot writes

- When the user clicks **Nudge** or **Post brief**, or asks the agent to nudge a blocker owner, Unknot posts a
  Jira comment to the relevant issue as the signed-in user.
- When a newly created "Blocks" link closes a loop of open work, Unknot posts a warning comment to that issue
  as the app.

## Data sharing and retention

No data leaves the Atlassian platform. No analytics, tracking or advertising. Removing the app from the site
removes its Forge-hosted storage.

## Contact

Suman Patra — ifelse.codes@gmail.com
