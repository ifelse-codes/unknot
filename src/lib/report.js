// Service layer: builds project / issue reports from Jira + Teamwork Graph and runs write actions (nudges, briefs).
import { kvs } from '@forge/kvs';
import {
  getProject,
  searchProjectIssues,
  getIssuesBestEffort,
  getIssue,
  postComment,
  assertIssueKey,
  assertProjectKey,
  adfDoc,
  adfParagraph,
  adfText,
  adfMention,
  siteUrlFromContext,
} from './jira.js';
import { normaliseIssue, analyseProject, analyseIssue, isOpen } from './analysis.mjs';
import { getUserTeams, getTeamMembers, getTeamGoalLinks, isTwgUnavailable } from './twg.js';

const REPORT_TTL_MS = 90 * 1000;

function serializeNode(node, assigneeTeams) {
  if (!node) return null;
  return {
    key: node.key,
    summary: node.summary,
    status: node.status,
    statusCategory: node.statusCategory,
    issueType: node.issueType,
    priority: node.priority,
    assignee: node.assignee || null,
    assigneeTeams: node.assignee ? assigneeTeams?.[node.assignee.accountId]?.map((t) => t.displayName) || [] : [],
    teamIds: node.assignee ? assigneeTeams?.[node.assignee.accountId]?.map((t) => t.id) || [] : [],
    projectKey: node.projectKey,
    projectName: node.projectName,
    inProject: node.inProject !== false,
    updated: node.updated,
    created: node.created,
    url: node.url,
  };
}

async function buildReport(project, projectIssues, { truncated = false, context = {}, externalIssues = null } = {}) {
  const { projectKey, name: projectName } = project;
  const siteUrl = siteUrlFromContext(context);
  const cloudId = context.cloudId || 'site';
  const installContext = context.installContext;

  const nodes = projectIssues.map((i) => normaliseIssue(i, { inProject: true, projectKey, projectName, siteUrl }));
  const rawLinksByKey = Object.fromEntries(projectIssues.map((i) => [i.key, i.fields?.issuelinks || []]));
  const inProjectKeys = new Set(nodes.map((n) => n.key));

  // External issues referenced by Blocks links: fetch rich nodes (status/assignee) so cross-project blockers are actionable.
  let externalFetched = externalIssues;
  if (!externalFetched) {
    const externalKeys = new Set();
    for (const links of Object.values(rawLinksByKey)) {
      for (const l of links) {
        if (l?.type?.name !== 'Blocks') continue;
        for (const side of [l.outwardIssue, l.inwardIssue]) {
          if (side?.key && !inProjectKeys.has(side.key)) externalKeys.add(side.key);
        }
      }
    }
    const capped = [...externalKeys].slice(0, 24);
    externalFetched = capped.length ? await getIssuesBestEffort(capped) : [];
  }
  const externalNodes = externalFetched
    .filter((f) => f.issue)
    .map((f) => normaliseIssue(f.issue, { inProject: false, projectKey, projectName, siteUrl }));

  const analysis = analyseProject({ nodes, rawLinksByKey, extraNodes: externalNodes, projectKey, projectName, siteUrl });

  // ---- Teamwork Graph enrichment: people -> teams -> goals --------------------------------
  const involvedAccountIds = new Set();
  for (const key of analysis.openSet) {
    const n = analysis.nodeMap.get(key);
    if (n?.assignee?.accountId) involvedAccountIds.add(n.assignee.accountId);
  }
  for (const s of analysis.stale) {
    if (s.from?.assignee?.accountId) involvedAccountIds.add(s.from.assignee.accountId);
    if (s.to?.assignee?.accountId) involvedAccountIds.add(s.to.assignee.accountId);
  }
  const accountIds = [...involvedAccountIds].slice(0, 14);

  const assigneeTeams = {};
  let twgStatus = { status: 'ok', message: null };
  let teamGoalLinks = [];
  try {
    const [teamLists, goalLinks] = await Promise.all([
      Promise.all(accountIds.map((id) => getUserTeams(id, installContext, cloudId))),
      getTeamGoalLinks(installContext, cloudId),
    ]);
    accountIds.forEach((id, idx) => { assigneeTeams[id] = teamLists[idx] || []; });
    teamGoalLinks = goalLinks || [];
  } catch (e) {
    console.log('Unknot: Teamwork Graph enrichment failed', String(e));
    twgStatus = {
      status: 'unavailable',
      message: isTwgUnavailable(e)
        ? 'Teamwork Graph context is not available for this install (scopes not granted or graph unreachable). Blocker findings still come from Jira links.'
        : `Teamwork Graph context could not be loaded: ${String(e.message || e).slice(0, 160)}`,
    };
  }

  // Which teams matter for this project: teams of involved assignees + a team named after the project.
  const relevantTeams = new Map(); // displayName -> {id, displayName, description}
  for (const teams of Object.values(assigneeTeams)) {
    for (const t of teams) if (t?.id) relevantTeams.set(t.displayName, t);
  }
  const projectTeamName = projectName && [...relevantTeams.keys()].find((n) => n.toLowerCase() === projectName.toLowerCase());
  const teamNamesForGoals = new Set(relevantTeams.keys());
  if (projectTeamName) teamNamesForGoals.add(projectTeamName);

  // Goals contributed to by relevant teams (from the persisted Teamwork Graph query).
  const goalMap = new Map();
  for (const link of teamGoalLinks) {
    if (!teamNamesForGoals.has(link.team.name)) continue;
    const g = goalMap.get(link.goal.id) || { id: link.goal.id, key: link.goal.key, name: link.goal.name, url: link.goal.url, teams: [] };
    if (!g.teams.includes(link.team.name)) g.teams.push(link.team.name);
    goalMap.set(link.goal.id, g);
  }

  // Team directory (only teams relevant to this report), most relevant first:
  // the team named after the project, then teams contributing to goals, then the rest.
  const teamScore = (t) => {
    let s = 0;
    if (projectName && t.displayName.toLowerCase() === projectName.toLowerCase()) s += 4;
    if ([...goalMap.values()].some((g) => g.teams.includes(t.displayName))) s += 2;
    if (t.description) s += 1;
    return s;
  };
  const teamList = [...relevantTeams.values()].sort((a, b) => teamScore(b) - teamScore(a) || a.displayName.localeCompare(b.displayName));
  const rosterTargets = teamList.slice(0, 6);
  let rosters = [];
  try {
    rosters = await Promise.all(rosterTargets.map((t) => getTeamMembers(t.id, installContext, cloudId)));
  } catch (e) {
    rosters = rosterTargets.map(() => []);
  }
  const teamDirectory = teamList.map((t, idx) => ({
    id: t.id,
    displayName: t.displayName,
    description: t.description || null,
    members: (rosters[idx] || []).map((m) => ({ name: m.name, accountId: m.accountId })),
    goals: [...goalMap.values()].filter((g) => g.teams.includes(t.displayName)).map((g) => ({ key: g.key, name: g.name, url: g.url })),
  }));

  const goals = [...goalMap.values()].sort((a, b) => b.teams.length - a.teams.length || a.name.localeCompare(b.name));

  const ser = (n) => serializeNode(n, assigneeTeams);
  const report = {
    ok: true,
    project: { key: projectKey, name: projectName, projectTypeKey: project.projectTypeKey || null },
    generatedAt: new Date().toISOString(),
    truncated: Boolean(truncated),
    verdict: analysis.verdict,
    counts: analysis.counts,
    deadlocks: analysis.deadlocks.map((d) => ({
      id: d.id,
      keys: d.keys,
      openKeys: d.openKeys,
      cycle: d.cycle,
      cycleLabel: d.cycleLabel,
      title: d.title,
      edges: d.edges,
      items: d.items.map(ser),
    })),
    chains: analysis.chains.map((c) => ({
      keys: c.keys,
      length: c.length,
      label: c.label,
      items: c.items.map(ser),
    })),
    stale: analysis.stale.map((s) => ({ from: ser(s.from), to: ser(s.to) })),
    unassigned: analysis.unassigned.map((u) => ({ key: u.key, blockedCount: u.blockedCount, blocks: u.blocks, node: ser(u.node) })),
    leverage: analysis.leverage.slice(0, 6).map((l) => ({ key: l.key, unblocks: l.unblocks, node: ser(l.node) })),
    idleBlocked: analysis.idleBlocked.slice(0, 6).map((i) => ({ key: i.key, days: i.days, node: ser(i.node) })),
    openBlockedKeys: analysis.openBlocked,
    goals,
    teams: teamDirectory,
    twg: twgStatus,
  };
  return { report, analysis, assigneeTeams };
}

export async function getProjectReport(projectKey, context = {}, { useCache = true, force = false } = {}) {
  const key = assertProjectKey(projectKey);
  const cloudId = context.cloudId || 'site';
  const cacheKey = `unknot:report:${cloudId}:${key}`;
  if (useCache && !force) {
    try {
      const cachedEntry = await kvs.get(cacheKey);
      if (cachedEntry && Date.now() - cachedEntry.at < REPORT_TTL_MS) return cachedEntry.report;
    } catch (e) { /* ignore */ }
  }
  const [project, search] = await Promise.all([getProject(key), searchProjectIssues(key)]);
  const { report } = await buildReport(project, search.issues, { truncated: search.truncated, context });
  try { await kvs.set(cacheKey, { at: Date.now(), report }); } catch (e) { /* ignore */ }
  return report;
}

/** Issue-centred view. Uses the project report when possible, otherwise builds a local neighbourhood report. */
export async function getIssueReport(issueKey, context = {}) {
  const key = assertIssueKey(issueKey);
  const projectKey = key.split('-')[0];
  let report;
  let analysis;
  let assigneeTeams = {};
  let local = false;
  try {
    const built = await buildReportFromProject(projectKey, context);
    report = built.report;
    analysis = built.analysis;
    assigneeTeams = built.assigneeTeams;
    if (!analysis.nodeMap.has(key)) {
      local = true;
      const mini = await buildLocalNeighbourhood(key, context);
      report = mini.report;
      analysis = mini.analysis;
      assigneeTeams = mini.assigneeTeams;
      local = false;
    }
  } catch (e) {
    // Project scan failed (e.g. permission): fall back to the issue's own neighbourhood.
    const mini = await buildLocalNeighbourhood(key, context);
    report = mini.report;
    analysis = mini.analysis;
    assigneeTeams = mini.assigneeTeams;
  }
  const view = analyseIssue(analysis, key);
  if (!view) {
    return { ok: false, error: `Issue ${key} was not found or is not visible to the app.` };
  }
  const ser = (n) => serializeNode(n, assigneeTeams);
  const teamNames = new Set();
  if (view.issue.assignee?.accountId) (assigneeTeams[view.issue.assignee.accountId] || []).forEach((t) => teamNames.add(t.displayName));
  for (const b of [...view.openBlockers, ...view.doneBlockers]) {
    if (b.assignee?.accountId) (assigneeTeams[b.assignee.accountId] || []).forEach((t) => teamNames.add(t.displayName));
  }
  const projectTeam = report.teams?.find((t) => t.displayName.toLowerCase() === (report.project?.name || '').toLowerCase());
  if (projectTeam) teamNames.add(projectTeam.displayName);
  const goals = (report.goals || []).filter((g) => g.teams.some((t) => teamNames.has(t)));
  const chainHit = (analysis.chains || []).find((ch) => ch.keys.includes(key));
  const chain = chainHit ? { keys: chainHit.keys, label: chainHit.label, length: chainHit.length } : null;
  const deadlock = view.deadlock
    ? {
        id: view.deadlock.id,
        cycleLabel: view.deadlock.cycleLabel,
        cycle: view.deadlock.cycle,
        keys: view.deadlock.keys,
        openKeys: view.deadlock.openKeys,
        items: view.deadlock.items.map(ser),
      }
    : null;
  return {
    ok: true,
    issueKey: key,
    project: report.project,
    issue: ser(view.issue),
    isOpen: view.isOpen,
    isBlocked: view.isBlocked,
    openBlockers: view.openBlockers.map(ser),
    doneBlockers: view.doneBlockers.map(ser),
    openBlocking: view.openBlocking.map(ser),
    blocking: view.blocking.map(ser),
    deadlock,
    levels: view.levels.map((lvl) => lvl.map(ser)),
    chain,
    unblocks: view.unblocks,
    goals,
    teams: (report.teams || []).filter((t) => teamNames.has(t.displayName)),
    twg: report.twg,
    generatedAt: report.generatedAt,
  };
}

async function buildReportFromProject(projectKey, context) {
  const key = assertProjectKey(projectKey);
  const cloudId = context.cloudId || 'site';
  const cacheKey = `unknot:report:${cloudId}:${key}`;
  try {
    const cachedEntry = await kvs.get(cacheKey);
    if (cachedEntry && Date.now() - cachedEntry.at < REPORT_TTL_MS) {
      // Rebuild analysis from cached serialisable report is not possible (Maps), so always analyse fresh but reuse TWG cache (fast).
    }
  } catch (e) { /* ignore */ }
  const [project, search] = await Promise.all([getProject(key), searchProjectIssues(key)]);
  const built = await buildReport(project, search.issues, { truncated: search.truncated, context });
  try { await kvs.set(cacheKey, { at: Date.now(), report: built.report }); } catch (e) { /* ignore */ }
  return built;
}

/** Build a small report from just this issue and its direct/indirect neighbours (for large projects or restricted scans). */
async function buildLocalNeighbourhood(issueKey, context) {
  const siteUrl = siteUrlFromContext(context);
  const first = await getIssue(issueKey);
  const projectKey = issueKey.split('-')[0];
  const projectName = first.fields?.project?.name || projectKey;
  const rawByKey = { [first.key]: first.fields?.issuelinks || [] };
  const neighbourKeys = new Set();
  const collect = (links) => {
    for (const l of links || []) {
      if (l?.type?.name !== 'Blocks') continue;
      if (l.outwardIssue?.key && l.outwardIssue.key !== issueKey) neighbourKeys.add(l.outwardIssue.key);
      if (l.inwardIssue?.key && l.inwardIssue.key !== issueKey) neighbourKeys.add(l.inwardIssue.key);
    }
  };
  collect(rawByKey[first.key]);
  // One more hop so cycles/chain depth show up in the issue panel.
  const direct = await getIssuesBestEffort([...neighbourKeys].slice(0, 12));
  const issues = [{ key: first.key, ...first }];
  for (const { issue } of direct) {
    if (!issue) continue;
    rawByKey[issue.key] = issue.fields?.issuelinks || [];
    issues.push(issue);
    collect(issue.fields?.issuelinks || []);
  }
  const secondKeys = [...neighbourKeys].filter((k) => !issues.some((i) => i.key === k)).slice(0, 14);
  const second = secondKeys.length ? await getIssuesBestEffort(secondKeys) : [];
  for (const { issue } of second) {
    if (!issue) continue;
    rawByKey[issue.key] = issue.fields?.issuelinks || [];
    issues.push(issue);
  }
  const built = await buildReport({ key: projectKey, name: projectName, projectTypeKey: null }, issues, {
    truncated: true,
    context,
    externalIssues: [],
  });
  return built;
}

// ---------------------------------------------------------------------------------------------
// Write actions
// ---------------------------------------------------------------------------------------------

/** Post a nudge comment on the blocker that is holding up `issueKey`. */
export async function nudgeBlocker({ issueKey, blockerKey } = {}, context = {}) {
  const key = assertIssueKey(issueKey);
  const issueReport = await getIssueReport(key, context);
  if (!issueReport.ok) return { ok: false, error: issueReport.error || 'Issue not found' };
  const openBlockers = issueReport.openBlockers || [];
  if (!openBlockers.length) {
    return { ok: false, error: `${key} has no open blockers to nudge.` };
  }
  const target = blockerKey ? openBlockers.find((b) => b.key === assertIssueKey(blockerKey)) : openBlockers[0];
  if (!target) {
    return { ok: false, error: `${blockerKey || 'That issue'} is not an open blocker of ${key}.` };
  }
  const issue = issueReport.issue;
  const inline = [];
  if (target.assignee?.accountId) {
    inline.push(adfMention(target.assignee.accountId, target.assignee.displayName), adfText(' '));
  }
  inline.push(
    adfText(`Unknot: ${issue.key} (${issue.summary}) is waiting on this ${String(target.issueType || 'item').toLowerCase()}. `)
  );
  if (target.assignee?.accountId) {
    const teams = (target.assigneeTeams || []).slice(0, 2).join(', ');
    inline.push(adfText(`It is assigned to you${teams ? `; Teamwork Graph lists you on ${teams}` : ''}. Could you share what is needed or an ETA to unblock it?`));
  } else {
    inline.push(adfText('This blocker has no assignee, so nobody is driving it. Can someone pick it up or confirm it is no longer needed?'));
  }
  const content = [adfParagraph(...inline)];
  if (issueReport.chain) {
    content.push(adfParagraph(adfText(`Wait chain: ${issueReport.chain.label}`)));
  }
  const siteUrl = siteUrlFromContext(context);
  const posted = await postComment(target.key, adfDoc(content));
  return {
    ok: true,
    target: { key: target.key, summary: target.summary, assignee: target.assignee?.displayName || null },
    blockedIssue: { key: issue.key, summary: issue.summary },
    commentId: posted.id,
    url: siteUrl ? `${siteUrl}/browse/${target.key}?focusedCommentId=${posted.id}` : null,
    text: `Posted a nudge on ${target.key}${target.assignee?.displayName ? ` mentioning ${target.assignee.displayName}` : ''}.`,
  };
}

/** Post a structured brief (wait chain or circular wait) as a Jira comment. */
export async function postBrief({ projectKey, kind, id } = {}, context = {}) {
  const report = await getProjectReport(projectKey, context, { force: true });
  const siteUrl = siteUrlFromContext(context);
  if (kind === 'chain') {
    const chain = report.chains.find((c) => c.keys.join('>') === id || c.keys[0] === id);
    if (!chain) return { ok: false, error: 'Chain no longer found in the latest scan.' };
    const origin = chain.items[0];
    const inline = [];
    if (origin.assignee?.accountId) inline.push(adfMention(origin.assignee.accountId, origin.assignee.displayName), adfText(' '));
    inline.push(adfText(`Unknot found a ${chain.length}-deep wait chain starting here: ${chain.label}. `));
    const tail = chain.items[chain.items.length - 1];
    inline.push(adfText(`It ends at ${tail.key} (${tail.summary}), which cannot move until every item above it does.`));
    const content = [adfParagraph(...inline)];
    const rows = chain.items.map((it, idx) => `${idx + 1}. ${it.key} — ${it.summary} [${it.status}${it.assignee ? `, ${it.assignee.displayName}` : ', unassigned'}]`);
    content.push(adfParagraph(adfText('The chain:')), ...rows.map((r) => ({ type: 'paragraph', content: [adfText(r)] })));
    const goals = (report.goals || []).slice(0, 2);
    if (goals.length) {
      content.push(adfParagraph(adfText(`Goals linked to the teams behind this work on Teamwork Graph: ${goals.map((g) => g.name).join('; ')}.`)));
    }
    const posted = await postComment(origin.key, adfDoc(content));
    return {
      ok: true,
      postedTo: origin.key,
      url: siteUrl ? `${siteUrl}/browse/${origin.key}?focusedCommentId=${posted.id}` : null,
      text: `Posted the wait-chain brief on ${origin.key}.`,
    };
  }
  if (kind === 'deadlock') {
    const dl = report.deadlocks.find((d) => d.id === id || d.cycleLabel === id);
    if (!dl) return { ok: false, error: 'That circular wait is no longer present in the latest scan.' };
    const targetKey = dl.openKeys[0] || dl.keys[0];
    const target = dl.items.find((i) => i.key === targetKey);
    const content = [];
    const inline = [];
    if (target?.assignee?.accountId) inline.push(adfMention(target.assignee.accountId, target.assignee.displayName), adfText(' '));
    inline.push(adfText(`Unknot found a circular wait: ${dl.cycleLabel}. `));
    inline.push(adfText('Each item is waiting on the next one, so none of them can start. One of these links is wrong or the work needs splitting.'));
    content.push(adfParagraph(...inline));
    for (const it of dl.items) {
      content.push(adfParagraph(adfText(`${it.key} — ${it.summary} [${it.status}${it.assignee ? `, ${it.assignee.displayName}` : ', unassigned'}]`)));
    }
    const posted = await postComment(targetKey, adfDoc(content));
    return {
      ok: true,
      postedTo: targetKey,
      url: siteUrl ? `${siteUrl}/browse/${targetKey}?focusedCommentId=${posted.id}` : null,
      text: `Posted the circular-wait brief on ${targetKey}.`,
    };
  }
  return { ok: false, error: `Unknown brief kind: ${kind}` };
}
