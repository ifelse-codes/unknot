// Compact text formatting for Rovo agent actions and MCP tools.
// The Rovo LLM (or an external MCP client) turns these structured facts into the final answer.

function who(node) {
  if (!node) return 'unknown';
  const a = node.assignee ? node.assignee.displayName : 'unassigned';
  const teams = node.assigneeTeams && node.assigneeTeams.length ? ` (${node.assigneeTeams.join(', ')})` : '';
  return `${a}${teams}`;
}

function itemLine(node, idx = null) {
  const prefix = idx === null ? '' : `${idx + 1}. `;
  return `${prefix}${node.key} — ${node.summary} [${node.issueType}; ${node.status}; ${who(node)}]`;
}

export function formatProjectReport(report) {
  const p = report.project;
  const c = report.counts;
  const lines = [];
  lines.push(`UNKNOT BLOCKER REPORT — ${p.name} (${p.key})`);
  lines.push(`Verdict: ${report.verdict.toUpperCase()} · scanned ${c.scanned} issues · ${c.edges} "Blocks" links · ${c.openBlocked} open items blocked · ${c.deadlocks} circular wait(s) · ${c.staleLinks} stale link(s) · ${c.unassignedBlockers} unassigned blocker(s) · longest wait chain ${c.longestChain}`);
  if (report.truncated) lines.push('Note: only the most recently updated issues of this project were scanned.');

  lines.push('', 'CIRCULAR WAITS (deadlocks — open items waiting on each other):');
  if (!report.deadlocks.length) lines.push('- none found');
  report.deadlocks.forEach((d, i) => {
    lines.push(`${i + 1}. ${d.cycleLabel} (${d.openKeys.length} open items stuck)`);
    d.items.forEach((it) => lines.push(`   - ${itemLine(it)}`));
  });

  lines.push('', 'WAIT CHAINS (longest first):');
  if (!report.chains.length) lines.push('- none');
  report.chains.forEach((ch, i) => {
    lines.push(`${i + 1}. ${ch.label} — ${ch.length} deep`);
    ch.items.forEach((it) => lines.push(`   - ${itemLine(it)}`));
  });

  lines.push('', 'SINGLE POINTS OF BLOCKAGE (finishing one frees the most open work):');
  if (!report.leverage.length) lines.push('- none');
  report.leverage.slice(0, 4).forEach((l) => {
    lines.push(`- ${itemLine(l.node)} — transitively blocks ${l.unblocks} open item(s)`);
  });

  lines.push('', 'STALE LINKS (blocked by an item that is already Done):');
  if (!report.stale.length) lines.push('- none');
  report.stale.slice(0, 6).forEach((s) => {
    lines.push(`- ${s.to.key} (${s.to.status}) is still linked as blocked by ${s.from.key} "${s.from.summary}", which is Done. Clear the link.`);
  });

  lines.push('', 'UNASSIGNED BLOCKERS (open, nobody owns them, holding up other work):');
  if (!report.unassigned.length) lines.push('- none');
  report.unassigned.slice(0, 6).forEach((u) => {
    lines.push(`- ${itemLine(u.node)} — blocks ${u.blockedCount}: ${u.blocks.join(', ')}`);
  });

  if (report.idleBlocked.length) {
    lines.push('', 'IDLE BLOCKED WORK (blocked and untouched for 14+ days):');
    report.idleBlocked.slice(0, 5).forEach((i) => lines.push(`- ${itemLine(i.node)} — idle ${i.days} days`));
  }

  lines.push('', 'GOALS CONNECTED TO THE TEAMS BEHIND THIS WORK (Teamwork Graph):');
  if (report.twg.status !== 'ok') lines.push(`- Teamwork Graph context unavailable: ${report.twg.message}`);
  else if (!report.goals.length) lines.push('- no goal links found for the relevant teams');
  else report.goals.slice(0, 5).forEach((g) => lines.push(`- ${g.name}${g.key ? ` [${g.key}]` : ''} — contributed to by: ${g.teams.join(', ')}`));

  if (report.teams.length) {
    lines.push('', 'TEAMS (Teamwork Graph):');
    report.teams.slice(0, 6).forEach((t) => {
      const members = (t.members || []).slice(0, 6).map((m) => m.name).join(', ');
      lines.push(`- ${t.displayName}${t.description ? ` — ${t.description}` : ''}${members ? ` · members: ${members}` : ''}`);
    });
  }
  lines.push('', 'All items above come from live Jira issue links and Teamwork Graph. Never invent keys, people, or goals that are not listed.');
  return lines.join('\n');
}

export function formatIssueReport(r) {
  const issue = r.issue;
  const lines = [];
  lines.push(`UNKNOT — ${issue.key}: ${issue.summary}`);
  lines.push(`${issue.issueType} · ${issue.status} · assignee: ${who(issue)}${r.isOpen ? '' : ' · this item is Done'}`);
  if (r.deadlock) {
    lines.push('', `CIRCULAR WAIT: this item is part of a deadlock — ${r.deadlock.cycleLabel} (${r.deadlock.openKeys.length} open items). Nobody in the loop can start until one link is corrected.`);
    r.deadlock.items.forEach((it) => lines.push(`- ${itemLine(it)}`));
  }
  if (r.isOpen && r.openBlockers.length) {
    lines.push('', `BLOCKED BY (${r.openBlockers.length} open blocker${r.openBlockers.length === 1 ? '' : 's'}):`);
    r.openBlockers.forEach((b, i) => lines.push(itemLine(b, i)));
  } else if (r.isOpen) {
    lines.push('', 'NOT BLOCKED: no open blockers.');
  }
  if (r.doneBlockers.length) {
    lines.push('', 'STALE LINKS (blocker is already Done — clear the link):');
    r.doneBlockers.forEach((b) => lines.push(`- ${b.key} "${b.summary}" is ${b.status}`));
  }
  if (r.openBlocking && r.openBlocking.length) {
    lines.push('', `THIS BLOCKS (${r.openBlocking.length} open item${r.openBlocking.length === 1 ? '' : 's'} waiting on it):`);
    r.openBlocking.forEach((b, i) => lines.push(itemLine(b, i)));
  }
  if (r.levels && r.levels.length > 1) {
    lines.push('', 'FULL WAIT CHAIN (further upstream):');
    r.levels.slice(1).forEach((lvl, depth) => {
      lines.push(`- ${depth + 2} hop(s) upstream: ${lvl.map((n) => `${n.key} [${n.status}; ${who(n)}]`).join(', ')}`);
    });
  }
  if (r.unblocks > 0) lines.push('', `LEVERAGE: ${issue.key} transitively blocks ${r.unblocks} open item(s) downstream — finishing it unblocks them.`);
  if (r.goals.length) {
    lines.push('', 'GOALS CONNECTED TO THESE TEAMS (Teamwork Graph):');
    r.goals.slice(0, 4).forEach((g) => lines.push(`- ${g.name}${g.key ? ` [${g.key}]` : ''} — teams: ${g.teams.join(', ')}`));
  }
  if (r.twg.status !== 'ok') lines.push('', `Note: Teamwork Graph context unavailable (${r.twg.message}).`);
  lines.push('', 'Facts above are live from Jira issue links and Teamwork Graph. Do not invent keys or people.');
  return lines.join('\n');
}

export function formatNudgeResult(res) {
  if (!res.ok) return `Could not post nudge: ${res.error}`;
  return `Unknot posted a nudge comment on ${res.target.key} (${res.target.summary}), mentioning ${res.target.assignee || 'the team'} as the owner of the blocker holding up ${res.blockedIssue.key} (${res.blockedIssue.summary}).`;
}
