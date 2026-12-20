// Jira event triggers: when a "Blocks" issue link is created, check whether it closes a circular wait
// and warn the team right on the issue, before anyone wastes time waiting on a deadlock.
import { kvs } from '@forge/kvs';
import { getIssue, getIssuesBestEffort, postComment, adfDoc, adfParagraph, adfText, adfMention } from './lib/jira.js';

function blocksLinks(issue) {
  return (issue?.fields?.issuelinks || []).filter((l) => l?.type?.name === 'Blocks');
}

function isDone(issue) {
  return (issue?.fields?.status?.statusCategory?.key || '') === 'done';
}

function summaryOf(issue) {
  return {
    key: issue.key,
    summary: issue.fields?.summary || '(no summary)',
    status: issue.fields?.status?.name || 'Unknown',
    done: isDone(issue),
    assignee: issue.fields?.assignee ? { accountId: issue.fields.assignee.accountId, displayName: issue.fields.assignee.displayName } : null,
  };
}

/**
 * Handler for avi:jira:created:issuelink.
 * Fetches the source issue (authoritative link direction), walks the "Blocks" graph from it,
 * and posts a warning comment when the new link puts the issue inside a cycle of open work.
 */
export async function onIssueLinkCreated(event, context) {
  try {
    if (!event || event.selfGenerated) return;
    if (event.issueLinkType?.name !== 'Blocks') return;

    // Triggers run without a user context: all Jira calls here are made as the app.
    const appOpts = { asApp: true };

    // Same link event should only be processed once (Forge may retry deliveries).
    const dedupeKey = `unknot:trigger:link:${event.id}`;
    try {
      const seen = await kvs.get(dedupeKey);
      if (seen) return;
    } catch (e) { /* if cache unavailable, continue without dedupe */ }

    const source = await getIssue(String(event.sourceIssueId), undefined, appOpts);
    const sourceKey = source.key;
    if (isDone(source)) return;

    // Build downstream adjacency (blocker -> blocked) around the source by following Blocks links.
    const known = new Map([[sourceKey, source]]);
    const down = new Map(); // key -> Set(blocked keys)
    const up = new Map(); // key -> Set(blocker keys)
    const addEdge = (from, to) => {
      if (!from || !to || from === to) return;
      if (!down.has(from)) down.set(from, new Set());
      if (!up.has(to)) up.set(to, new Set());
      down.get(from).add(to);
      up.get(to).add(from);
    };
    const ingest = (issue) => {
      for (const l of blocksLinks(issue)) {
        if (l.outwardIssue?.key) addEdge(issue.key, l.outwardIssue.key);
        if (l.inwardIssue?.key) addEdge(l.inwardIssue.key, issue.key);
      }
    };
    ingest(source);

    // Lazily fetch neighbours (bounded) so we can walk a few hops.
    const toFetch = new Set();
    for (const l of blocksLinks(source)) {
      if (l.outwardIssue?.key) toFetch.add(l.outwardIssue.key);
      if (l.inwardIssue?.key) toFetch.add(l.inwardIssue.key);
    }
    let frontier = [...toFetch].slice(0, 16);
    for (let hop = 0; hop < 3 && frontier.length; hop++) {
      const missing = frontier.filter((k) => !known.has(k));
      if (missing.length) {
        // eslint-disable-next-line no-await-in-loop
        const fetched = await getIssuesBestEffort(missing, 'summary,status,issuetype,issuelinks,assignee,project', 4, appOpts);
        for (const { key, issue } of fetched) {
          if (issue) {
            known.set(key, issue);
            ingest(issue);
          }
        }
      }
      const next = new Set();
      for (const k of frontier) {
        for (const d of down.get(k) || []) next.add(d);
        for (const u of up.get(k) || []) next.add(u);
      }
      frontier = [...next].filter((k) => !known.has(k)).slice(0, 16);
    }

    // Find a simple cycle containing the source (DFS downstream from source back to source).
    const findCycle = () => {
      const path = [sourceKey];
      const visited = new Set();
      const dfs = (v, depth) => {
        if (depth > 7) return false;
        for (const w of down.get(v) || []) {
          if (w === sourceKey) return true;
          if (visited.has(w)) continue;
          visited.add(w);
          path.push(w);
          if (dfs(w, depth + 1)) return true;
          path.pop();
        }
        return false;
      };
      return dfs(sourceKey, 0) ? [...path, sourceKey] : null;
    };
    const cycle = findCycle();
    if (!cycle) return;

    // Only warn when at least two items in the cycle are still open.
    const cycleNodes = cycle.slice(0, -1).map((k) => (known.get(k) ? summaryOf(known.get(k)) : { key: k, summary: '', status: 'Unknown', done: false }));
    const openInCycle = cycleNodes.filter((n) => !n.done);
    if (openInCycle.length < 2) return;

    const sourceSummary = summaryOf(source);
    const inline = [];
    if (sourceSummary.assignee?.accountId) {
      inline.push(adfMention(sourceSummary.assignee.accountId, sourceSummary.assignee.displayName), adfText(' '));
    }
    inline.push(adfText(`Unknot — circular wait detected: ${cycle.join(' → ')}. `));
    inline.push(adfText(`These items block each other, so ${openInCycle.length} of them cannot start. Correct one of the "Blocks" links or split the work to break the loop.`));
    const content = [adfParagraph(...inline)];
    for (const n of cycleNodes) {
      content.push(adfParagraph(adfText(`${n.key} — ${n.summary} [${n.status}${n.assignee ? `, ${n.assignee.displayName}` : ', unassigned'}]`)));
    }
    content.push(adfParagraph(adfText('Posted automatically by Unknot because a new "Blocks" link closed this loop.')));
    await postComment(sourceKey, adfDoc(content), { asApp: true });
    try { await kvs.set(dedupeKey, Date.now()); } catch (e) { /* ignore */ }
    console.log(`Unknot: warned about circular wait ${cycle.join(' -> ')} on ${sourceKey}`);
  } catch (e) {
    console.log('Unknot onIssueLinkCreated failed', String(e));
  }
}
