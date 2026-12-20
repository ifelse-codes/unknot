# Unknot

**See what is really blocking delivery — and who can unblock it.**

Unknot is a Forge app for Jira, built for **Codegeist 2026: Build with context. Ship with confidence.**
It reads the "Blocks" links in Jira, finds the blockages teams miss (circular waits, deep wait chains,
single points of blockage, stale and unassigned blockers), and enriches them with **people, teams and goals
from Atlassian Teamwork Graph** so you know exactly who to nudge and why it matters.

- **App ID:** `ari:cloud:ecosystem::app/e6ef6b3d-6f5d-4d83-a196-87401c30d905`
- **Demo video (3:20):** https://youtu.be/-4qJ96ONeIA
- **Install link:** https://ifelse-codes.github.io/unknot/install.html (short redirect to the Atlassian installation page)
- **Devpost:** https://devpost.com/software/unknot
- **Category:** Apps for Software Teams
- **Bonus prize submitted:** Best app with Atlassian MCP (the app also implements Rovo agent/skill, Teamwork Graph integration and is shareable via installation link)
- **Runs on Atlassian:** eligible (no external egress, Forge-hosted functions and storage only)

---

## The problem

Every Jira board has "blocked" work, but the blockers are invisible until someone asks in standup:

- Two issues **block each other** (directly or through a longer loop), so nobody can start.
- A **3-deep chain** hides behind one stalled item: fixing the top item frees everyone below it.
- One issue is a **single point of blockage** for work in several projects — and has not moved in months.
- Links go **stale** (blocked by something already Done) or point at an **unassigned** blocker nobody drives.
- Even when you find the blocker, you still have to work out **who owns it** and **which goal it puts at risk**.

Unknot answers all of that in one place: a project cockpit, an issue panel, a Rovo agent, MCP tools and an
automatic guard that comments on an issue the moment a new link closes a loop.

## What Unknot does

| Surface | What it gives you |
| --- | --- |
| **Jira project page** (Unknot tab) | A blocker cockpit for the project: verdict banner, metrics, wait chains (longest first), circular waits (deadlocks), single points of blockage ranked by how many open items they free, stale links, unassigned blockers, idle blocked work, and the teams + goals connected to this work from Teamwork Graph. One-click **Post brief** on the top item of any chain or deadlock. |
| **Jira issue panel** (Unknot blockers) | On any issue: what blocks it (with owner and Teamwork Graph teams), what it blocks, whether it sits in a circular wait, its wait chain, how much work finishing it frees downstream, and one-click **Nudge** that posts a Jira comment mentioning the blocker's owner with the wait-chain evidence. |
| **Rovo agent — Unknot** | Chat: "What's blocking the Mobile Dev project?", "Why is MOBL-43 stuck?", "Find circular waits in my project", "Nudge the owner of the blocker on MOBL-43". Backed by four actions: `get-project-knots`, `get-issue-blockers`, `nudge-blocker`, `my-blocked-work`. |
| **Rovo skill — `unblock-triage`** | A reusable playbook that teaches any Rovo agent how to triage blocked work in urgency order (deadlocks → chains → blockage points → stale links → unassigned blockers). |
| **Atlassian MCP tools** (`rovo:mcp`) | The same four actions are exposed as MCP tools for Rovo Studio custom agents and third-party MCP clients at `https://mcp.atlassian.com/forge/e6ef6b3d-6f5d-4d83-a196-87401c30d905`. |
| **Automatic link guard** (`avi:jira:created:issuelink`) | When a new "Blocks" link closes a loop of open work, Unknot comments on the issue immediately with the cycle and the people involved — before anyone wastes time waiting on a deadlock. |

## How it uses Atlassian context

**Jira (authoritative blocker graph)**
- JQL search (`/rest/api/3/search/jql`) loads the project's issues and their `issuelinks`.
- Only Jira's standard **Blocks** link type becomes a graph edge (`blocker → blocked`); other link types are ignored.
- Cross-project blockers referenced by links are loaded as rich nodes too, so chains that leave the project are shown with real status and assignee.
- Comments are posted through the Jira comment REST API using ADF (with real `mention` nodes), as the signed-in user for nudges/briefs and as the app for the automatic link guard.

**Teamwork Graph (the context layer)**
- **Curated query `atlassianUserInTeams`** — maps each person on the blocking work to their Atlassian teams (`Team Pulse`, `Mobile Dev`, ...).
- **Curated query `atlassianTeamMembers`** — team rosters, shown with the team descriptions.
- **Persisted Cypher query owned by this app** — `(AtlassianTeam)-[:atlassian_team_contributes_to_atlassian_goal]->(AtlassianGoal)` (registered against this app, executed through `customQuery` by `queryKey`), so the report shows the goals the teams behind the work contribute to, for example *"Capitalize on Emerging Technology Trends"* for Mobile Dev and Platform Dev.
- **Curated query `atlassianUserAssignedJiraWorkItems`** — powers "What's blocking my work?" in the Rovo agent / MCP tool `my-blocked-work`.
- All Teamwork Graph calls run **as the signed-in user** (`api.asUser().requestTeamworkGraph`), only read `read:graph:*` scopes are requested, and results are cached in Forge storage (KVS) for a short time.
- If Teamwork Graph scopes are not granted or the API is unreachable, the app **degrades gracefully**: Jira blocker findings still work and the UI/agent says that Teamwork Graph context is unavailable.

> Note: on the Codegeist "One Atlas" demo site the Jira work-item hierarchy curated query currently returns a
> server-side `not implemented` error and the graph holds no `jira_work_item_blocks` edges, so Unknot takes the
> blocker edges from Jira's own issue links (the documented cross-check) and uses Teamwork Graph for the people,
> teams and goals around them.

## Architecture

```
Jira issue links ──► src/lib/jira.js ─┐
                                      ├─► src/lib/report.js ──► src/lib/analysis.mjs (pure graph analysis)
Teamwork Graph ───► src/lib/twg.js ───┘            │
                                                   ├─► project page UI (src/frontend/index.jsx)
                                                   ├─► issue panel UI (src/frontend/issue-panel.jsx)
                                                   ├─► Rovo actions / MCP tools (src/actions.js)
                                                   └─► link trigger (src/triggers.js)
```

- **`src/lib/analysis.mjs`** — pure, dependency-free graph analysis: Tarjan strongly connected components (deadlocks), open-only condensation DAG (longest wait chains), transitive reachability (single points of blockage / leverage), stale links, unassigned blockers, idle blocked work, and the per-issue view. Unit-tested offline.
- **`src/lib/jira.js`** — Jira REST helpers (`search/jql` with cursor pagination, project lookup by key or name, issue fetch with bounded concurrency, ADF builders, comment posting).
- **`src/lib/twg.js`** — Teamwork Graph client with KVS caching and graceful degradation.
- **`src/lib/report.js`** — builds the project/issue report JSON used by every surface and runs the write actions (nudge, chain brief, deadlock brief).
- **`src/lib/format.js`** — compact facts-only text for the Rovo agent and MCP tools (the LLM turns facts into prose; it never sees raw JSON).
- **`src/actions.js`** — the four Rovo actions / MCP tools.
- **`src/triggers.js`** — `avi:jira:created:issuelink` handler that detects a newly closed loop and comments once.
- **`src/frontend/`** — UI Kit (native) project page and issue panel.
- **`agent-resources/agent-prompt.md`**, **`skills/unblock-triage/SKILL.md`** — Rovo agent prompt and reusable skill.
- **`test/`** — Node test runner tests against synthetic graphs and fixtures captured from the One Atlas demo data.

## Permissions

| Scope | Why |
| --- | --- |
| `read:jira-work` | Read projects, issues, issue links, comments |
| `write:jira-work` | Post nudge comments and briefs; automatic link-guard comments |
| `read:graph:issue:jira` | Read Jira work items referenced by Teamwork Graph queries |
| `read:graph:user:atlassian` | Read Atlassian users (assignees, team members) |
| `read:graph:team:atlassian` | Read Atlassian teams and memberships |
| `read:graph:goal:atlassian` | Read Atlassian goals linked to teams |

Installing an app with Teamwork Graph scopes requires a site/organization admin (the Codegeist dev site
administrator is one). The app makes no external network requests.

## Run it locally

```bash
npm install
npm test                          # offline unit tests for the graph analysis
forge login
forge deploy -e development
forge install -e development --site <your-site>.atlassian.net -p Jira --confirm-scopes
forge tunnel                      # optional: live logs while developing
```

For production / sharing with judges:

```bash
forge deploy -e production
forge install -e production --site <your-site>.atlassian.net -p Jira --confirm-scopes
# then Developer Console → your app → Distribution → Sharing → copy the installation link
```

### Persisted Teamwork Graph query

`src/lib/twg.js` executes one persisted Cypher query registered for this app:

```cypher
MATCH (t:AtlassianTeam)-[:atlassian_team_contributes_to_atlassian_goal]->(g:AtlassianGoal)
RETURN t, g
```

It is registered through `POST /gateway/api/twg/cypher-queries` with the app ID and stored by `queryKey`
(`8eb2de88-4ed0-425a-a02f-35bfab5b2234` for this app). If you register the app under a new app ID, submit
the query again and update `TEAM_GOALS_QUERY_KEY` in `src/lib/twg.js`.

## Testing instructions (for judges)

1. Open the installation link while signed in as an administrator of your Codegeist development site and
   install Unknot for **Jira**. Approve the listed scopes (the Teamwork Graph scopes need org-admin rights;
   the Codegeist dev site admin has them).
2. Open the **Mobile Dev (MOBL)** project → **Unknot** tab in the project navigation. (Any project with
   "Blocks" links works; for example `MC` or `ENGS`.) The page scans the project with Jira and Teamwork Graph
   and shows wait chains, blockage points, stale/unassigned items and the connected goals & teams.
3. Click **Post brief on MOBL-40** — a structured comment appears on MOBL-40 (mentioning the owner).
4. Open issue **MOBL-43** → **View app actions** (the bolt menu near the title) → **Unknot blockers**. The
   panel shows *Blocked by MOBL-40* with owner and teams, *Blocking MOBL-47*, the wait chain and goals, plus a
   **Nudge Mitch** button that posts a mention comment on MOBL-40.
5. Open **Rovo** chat → agent selector → **Browse agents** → **Unknot** → ask
   *"What's blocking the Mobile Dev project?"*. The agent calls the Unknot action and answers with the facts.
6. (Optional) Test the link guard: on MOBL-47 add a "Blocks" link from MOBL-47 to MOBL-40. A circular wait
   comment appears on the issue from the app. Remove the link afterwards.
7. (Optional, MCP) In Atlassian Administration → Apps → **Connected apps** → Unknot → enable external MCP
   tools, then add `https://mcp.atlassian.com/forge/e6ef6b3d-6f5d-4d83-a196-87401c30d905` as a remote MCP
   server in Rovo Studio or your MCP client and try `get-project-knots` with `{"projectName": "Mobile Dev"}`.

## Notes and limits

- Scans the 400 most recently updated issues of a project per pass (4 pages of 100). Blockers referenced by
  links outside the project are fetched individually (up to 24) so cross-project chains still show.
- Only Jira's standard **Blocks** link type is treated as a blocker edge.
- Reports are cached for 90 seconds in Forge storage; **Rescan** forces a fresh scan.
- Deadlocks require at least two open items in the same strongly connected component (or an open self-loop).
- Teamwork Graph goal links are team-level (`Team contributes to Goal`); Unknot never claims an issue-level
  goal link that the graph does not have.
