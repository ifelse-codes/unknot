// Rovo agent actions + MCP tools. Every function returns { output: <text> } so Rovo / MCP clients can read it.
import api from '@forge/api';
import { resolveProjectRef, getIssue, assertIssueKey } from './lib/jira.js';
import { getProjectReport, getIssueReport, nudgeBlocker } from './lib/report.js';
import { formatProjectReport, formatIssueReport, formatNudgeResult } from './lib/format.js';

function invocationContext(context, payload) {
  const installContext = context?.installContext || null;
  const cloudId = context?.cloudId || payload?.context?.cloudId || (installContext ? String(installContext).split('/').pop() : null);
  return {
    cloudId,
    installContext,
    siteUrl: context?.siteUrl || '',
    principal: context?.principal || (context?.accountId ? { accountId: context.accountId } : null),
  };
}

/** Action: report what is blocking delivery in a Jira project. */
export async function getProjectKnots(payload = {}, context = {}) {
  try {
    // When invoked from a Jira project/issue context, the payload carries the project key.
    const jiraCtx = payload?.context?.jira || {};
    const projectKey = payload.projectKey || jiraCtx.projectKey || undefined;
    const projectName = payload.projectName || undefined;
    const project = await resolveProjectRef({ projectKey, projectName });
    if (!project) {
      return { output: `No Jira project matched "${payload.projectKey || payload.projectName || ''}". Ask the user for the project key (for example MOBL for Mobile Dev) and try again.` };
    }
    const report = await getProjectReport(project.key, invocationContext(context, payload));
    return { output: formatProjectReport(report), projectKey: project.key, verdict: report.verdict };
  } catch (e) {
    console.log('getProjectKnots failed', String(e));
    return { output: `Unknot could not read the blocker graph: ${String(e.message || e).slice(0, 200)}` };
  }
}

/** Action: explain what blocks one Jira issue and what it blocks. */
export async function getIssueBlockers(payload = {}, context = {}) {
  try {
    const jiraCtx = payload?.context?.jira || {};
    const rawKey = payload.issueKey || (jiraCtx.issueKey ? `${jiraCtx.projectKey || ''}-${jiraCtx.issueKey}` : '');
    const issueKey = assertIssueKey(String(rawKey || '').trim().toUpperCase());
    const report = await getIssueReport(issueKey, invocationContext(context, payload));
    if (!report.ok) return { output: report.error || `Issue ${issueKey} was not found.` };
    return { output: formatIssueReport(report), issueKey };
  } catch (e) {
    console.log('getIssueBlockers failed', String(e));
    return { output: `Unknot could not analyse that issue: ${String(e.message || e).slice(0, 200)}` };
  }
}

/** Action: post a nudge comment on the blocker holding up an issue, mentioning its owner. */
export async function nudgeBlockerAction(payload = {}, context = {}) {
  try {
    const jiraCtx = payload?.context?.jira || {};
    const fallbackKey = jiraCtx.issueKey ? `${jiraCtx.projectKey || ''}-${jiraCtx.issueKey}` : '';
    const issueKey = String(payload.issueKey || fallbackKey || '').trim().toUpperCase();
    const blockerKey = payload.blockerKey ? String(payload.blockerKey).trim().toUpperCase() : undefined;
    const res = await nudgeBlocker({ issueKey, blockerKey }, invocationContext(context, payload));
    return { output: formatNudgeResult(res), ok: Boolean(res.ok) };
  } catch (e) {
    console.log('nudgeBlockerAction failed', String(e));
    return { output: `Unknot could not post the nudge: ${String(e.message || e).slice(0, 200)}` };
  }
}

/** Action: check the signed-in user's own assigned work for blockers (uses Teamwork Graph for the work list). */
export async function myBlockedWork(payload = {}, context = {}) {
  try {
    const accountId = context?.principal?.accountId || context?.accountId;
    if (!accountId) return { output: 'I could not identify the signed-in user. Ask for a project key or issue key instead.' };
    const installContext = context?.installContext || null;
    const headers = installContext ? { 'X-Query-Context': installContext } : {};
    const query = `query unknot_myassigned($userId: ID!) {
      atlassianUserAssignedJiraWorkItems(userId: $userId, first: 25) {
        edges { node { ... on JiraWorkItem { key summary status { name statusCategory { key } } } } }
        pageInfo { hasNextPage endCursor }
      }
    }`;
    const res = await api.asUser().requestTeamworkGraph(query, { userId: `ari:cloud:identity::user/${accountId}` }, 'unknot_myassigned', null, headers);
    const json = await res.json();
    if (json.errors?.length) {
      return { output: `Teamwork Graph could not list your assigned work: ${json.errors[0].message}. Ask for a project key or issue key instead.` };
    }
    const items = (json.data?.atlassianUserAssignedJiraWorkItems?.edges || []).map((e) => e.node).filter(Boolean);
    const openKeys = items.filter((i) => i.status?.statusCategory?.key !== 'done').map((i) => i.key).slice(0, 12);
    const blocked = [];
    for (const key of openKeys) {
      // eslint-disable-next-line no-await-in-loop
      const issue = await getIssue(key, 'summary,status,issuetype,issuelinks,assignee,project');
      const links = (issue.fields?.issuelinks || []).filter((l) => l.type?.name === 'Blocks');
      const blockers = links
        .filter((l) => l.inwardIssue)
        .map((l) => ({ key: l.inwardIssue.key, summary: l.inwardIssue.fields?.summary, status: l.inwardIssue.fields?.status?.name, assignee: l.inwardIssue.fields?.assignee?.displayName || 'unassigned' }))
        .filter((b) => (b.status || '').toLowerCase() !== 'done');
      if (blockers.length) blocked.push({ key, summary: issue.fields?.summary, blockers });
    }
    if (!blocked.length) {
      return { output: `None of your ${openKeys.length} open assigned work item(s) has an open blocker from "Blocks" links. (Work list from Teamwork Graph: ${items.length} assigned item(s).)` };
    }
    const lines = [`Your assigned work with open blockers (${blocked.length} of ${openKeys.length} open items):`];
    for (const b of blocked) {
      lines.push(`- ${b.key} — ${b.summary}`);
      for (const bl of b.blockers) lines.push(`    blocked by ${bl.key} "${bl.summary}" [${bl.status}; ${bl.assignee}]`);
    }
    return { output: lines.join('\n') };
  } catch (e) {
    console.log('myBlockedWork failed', String(e));
    return { output: `Unknot could not check your assigned work: ${String(e.message || e).slice(0, 200)}` };
  }
}
