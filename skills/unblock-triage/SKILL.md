---
name: unblock-triage
description: Triage blocked Jira work with Unknot. Use when a user asks what is blocking a project or issue, why delivery is stuck, who to nudge, or wants to post an unblock brief.
allowed-tools: get-project-knots get-issue-blockers my-blocked-work nudge-blocker
---

# Unblock triage playbook

1. Scope the question.
   - Project question ("what's blocking Mobile Dev?") -> call `get-project-knots` with `projectKey` (e.g. MOBL) or `projectName`.
   - Single issue ("why is MOBL-43 stuck?") -> call `get-issue-blockers` with the issue key.
   - "What's blocking my work?" -> call `my-blocked-work`.
2. Triage the facts in this order of urgency:
   - Circular waits (deadlocks): items block each other, so none can start. Recommend correcting one "Blocks" link or splitting the work.
   - Longest wait chain: the item at the top is the one to chase. Name its assignee and the item at the tail that is stuck behind it.
   - Single points of blockage: an item that transitively blocks many open items. Highest leverage to nudge first.
   - Stale links: still linked as blocked by work that is Done. Recommend removing the link.
   - Unassigned blockers: open, nobody owns them. Ask who can take them.
3. Use Teamwork Graph context (teams, rosters, goals) for "why it matters" and who owns the work. Say it comes from Teamwork Graph.
4. Propose one concrete next step: post the brief on the top item from the Unknot project page, or nudge the owner with `nudge-blocker`. Call `nudge-blocker` only when the user explicitly confirms.
5. Be honest about gaps: if Teamwork Graph context was unavailable, say so and report what the Jira blocker links show.
