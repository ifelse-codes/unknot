// Pure blocker-graph analysis for Unknot. No Forge imports: unit-testable with plain Node.
//
// Vocabulary:
//   - edge blocker -> blocked  ("A blocks B" in Jira means A must finish before B can proceed)
//   - "open" item = status category is not done
//   - "deadlock"  = strongly connected component among open items with 2+ items (or a self-loop)
//   - "stale"     = open item still linked as blocked by a blocker that is already Done

const DONE = 'done';

export function isDone(node) {
  return Boolean(node && node.statusCategory === DONE);
}

export function isOpen(node) {
  return Boolean(node && !isDone(node));
}

/** Normalise a Jira issue (REST v3 shape) into a flat node. */
export function normaliseIssue(issue, { inProject = true, projectKey = null, projectName = null, siteUrl = '' } = {}) {
  const f = issue.fields || {};
  const status = f.status || {};
  const category = status.statusCategory?.key || 'new';
  return {
    key: issue.key,
    id: String(issue.id || f.id || ''),
    summary: f.summary || '(no summary)',
    status: status.name || 'Unknown',
    statusCategory: category,
    issueType: f.issuetype?.name || 'Issue',
    assignee: f.assignee
      ? {
          accountId: f.assignee.accountId,
          displayName: f.assignee.displayName || 'Unknown',
          avatarUrl: f.assignee.avatarUrls?.['24x24'] || null,
        }
      : null,
    priority: f.priority?.name || null,
    updated: f.updated || null,
    created: f.created || null,
    projectKey: issue.key ? issue.key.split('-')[0] : projectKey,
    projectName: f.project?.name || projectName || null,
    inProject,
    url: siteUrl && issue.key ? `${siteUrl}/browse/${issue.key}` : null,
  };
}

/** Minimal node built from an issuelink's outward/inward issue stub. */
function stubNode(linkIssue, { inProject, projectKey, projectName, siteUrl }) {
  const f = linkIssue.fields || {};
  const status = f.status || {};
  return {
    key: linkIssue.key,
    id: String(linkIssue.id || ''),
    summary: f.summary || '(summary unavailable)',
    status: status.name || 'Unknown',
    statusCategory: status.statusCategory?.key || 'new',
    issueType: f.issuetype?.name || 'Issue',
    assignee: f.assignee
      ? { accountId: f.assignee.accountId, displayName: f.assignee.displayName || 'Unknown', avatarUrl: f.assignee.avatarUrls?.['24x24'] || null }
      : null,
    priority: f.priority?.name || null,
    updated: f.updated || null,
    created: f.created || null,
    projectKey: linkIssue.key ? linkIssue.key.split('-')[0] : projectKey,
    projectName,
    inProject,
    url: siteUrl && linkIssue.key ? `${siteUrl}/browse/${linkIssue.key}` : null,
    stub: true,
  };
}

/**
 * Build the blocker graph from normalised project issues (with raw issuelinks kept on `_links`).
 * Returns nodes Map and adjacency Maps: upstream (blockers of X) and downstream (blocked by X).
 */
export function buildGraph(nodes, rawLinksByKey, { projectKey, projectName, siteUrl }) {
  const nodeMap = new Map();
  for (const n of nodes) nodeMap.set(n.key, n);
  const upstream = new Map(); // key -> Set(blocker keys)
  const downstream = new Map(); // key -> Set(blocked keys)
  const addEdge = (from, to) => {
    if (!from || !to || from === to) return;
    if (!downstream.has(from)) downstream.set(from, new Set());
    if (!upstream.has(to)) upstream.set(to, new Set());
    downstream.get(from).add(to);
    upstream.get(to).add(from);
  };
  for (const [key, links] of Object.entries(rawLinksByKey || {})) {
    for (const link of links || []) {
      if (link?.type?.name !== 'Blocks') continue;
      if (link.outwardIssue?.key) {
        // this issue blocks outwardIssue
        if (!nodeMap.has(link.outwardIssue.key)) {
          nodeMap.set(link.outwardIssue.key, stubNode(link.outwardIssue, { inProject: false, projectKey, projectName, siteUrl }));
        }
        addEdge(key, link.outwardIssue.key);
      }
      if (link.inwardIssue?.key) {
        // inwardIssue blocks this issue
        if (!nodeMap.has(link.inwardIssue.key)) {
          nodeMap.set(link.inwardIssue.key, stubNode(link.inwardIssue, { inProject: false, projectKey, projectName, siteUrl }));
        }
        addEdge(link.inwardIssue.key, key);
      }
    }
  }
  // Guarantee every node has entries.
  for (const key of nodeMap.keys()) {
    if (!upstream.has(key)) upstream.set(key, new Set());
    if (!downstream.has(key)) downstream.set(key, new Set());
  }
  return { nodeMap, upstream, downstream };
}

/**
 * Tarjan strongly connected components (iterative-safe enough for hundreds of nodes; recursive ok here).
 * Returns array of components (arrays of keys). Each component is emitted in reverse topological order.
 */
export function stronglyConnected(nodeKeys, downstream) {
  let index = 0;
  const indices = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const components = [];
  const strongConnect = (v) => {
    indices.set(v, index);
    low.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);
    for (const w of downstream.get(v) || []) {
      if (!indices.has(w)) {
        strongConnect(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v), indices.get(w)));
      }
    }
    if (low.get(v) === indices.get(v)) {
      const comp = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        comp.push(w);
      } while (w !== v);
      components.push(comp);
    }
  };
  for (const k of nodeKeys) if (!indices.has(k)) strongConnect(k);
  return components;
}

/** Find one concrete simple cycle inside a component: [a, b, ..., a]. */
function findCycle(comp, downstream, nodeMap) {
  const compSet = new Set(comp);
  if (comp.length === 1) {
    const k = comp[0];
    return (downstream.get(k) || new Set()).has(k) ? [k, k] : null;
  }
  // Start from an open item when possible for a meaningful cycle.
  const starts = [...comp].sort((a, b) => Number(isOpen(nodeMap.get(b))) - Number(isOpen(nodeMap.get(a))));
  const start = starts[0];
  const visited = new Set();
  const path = [];
  const dfs = (v) => {
    visited.add(v);
    path.push(v);
    for (const w of downstream.get(v) || []) {
      if (!compSet.has(w)) continue;
      if (w === start) return true;
      if (!visited.has(w) && dfs(w)) return true;
    }
    path.pop();
    return false;
  };
  if (dfs(start)) return [...path, start];
  return null;
}

/**
 * Full project analysis.
 * @param {object} args
 * @param {Array} args.nodes normalised in-project issues (all statuses)
 * @param {object} args.rawLinksByKey map key -> raw issuelinks array
 * @param {Array} [args.extraNodes] extra nodes discovered via links (e.g. rich external nodes fetched later)
 */
export function analyseProject({ nodes, rawLinksByKey, extraNodes = [], projectKey, projectName, siteUrl = '' }) {
  // Merge rich extra nodes (for external keys referenced by links).
  const projectNodes = nodes.map((n) => ({ ...n, inProject: true }));
  const graph = buildGraph([...projectNodes, ...extraNodes.filter((e) => e && e.key)], rawLinksByKey, { projectKey, projectName, siteUrl });
  // Add extra nodes even if they were not directly referenced as links (keeps assignees etc.).
  for (const e of extraNodes) if (e && e.key && !graph.nodeMap.has(e.key)) graph.nodeMap.set(e.key, e);
  const { nodeMap, upstream, downstream } = graph;

  const allKeys = [...nodeMap.keys()];
  const openKeys = allKeys.filter((k) => isOpen(nodeMap.get(k)));
  const openSet = new Set(openKeys);

  // --- Deadlocks: SCCs of the full graph that contain >= 2 open items (or an open self-loop).
  const compsAll = stronglyConnected(allKeys, downstream);
  const deadlocks = [];
  const deadlockByKey = new Map();
  for (const comp of compsAll) {
    const compSet = new Set(comp);
    const openInComp = comp.filter((k) => openSet.has(k));
    const selfLoopOpen = comp.length === 1 && openSet.has(comp[0]) && (downstream.get(comp[0]) || new Set()).has(comp[0]);
    if (openInComp.length >= 2 || selfLoopOpen) {
      const cycle = findCycle(openInComp.length ? openInComp : comp, downstream, nodeMap) || [openInComp[0], openInComp[0]];
      const items = comp.map((k) => nodeMap.get(k)).filter(Boolean);
      const edges = [];
      for (const from of comp) for (const to of downstream.get(from) || []) if (compSet.has(to)) edges.push({ from, to });
      const openItems = items.filter(isOpen);
      const dl = {
        id: [...openInComp].sort().join('|'),
        keys: comp.sort(),
        openKeys: openInComp.sort(),
        cycle,
        edges,
        items: openItems.sort((a, b) => a.key.localeCompare(b.key)),
        title: `Circular wait across ${openInComp.length} open item${openInComp.length === 1 ? '' : 's'}`,
        cycleLabel: cycle.join(' → '),
      };
      deadlocks.push(dl);
      for (const k of comp) deadlockByKey.set(k, dl);
    }
  }
  deadlocks.sort((a, b) => b.openKeys.length - a.openKeys.length || a.keys[0].localeCompare(b.keys[0]));

  // --- Stale links: open item still linked as blocked by a Done blocker.
  const stale = [];
  for (const to of openKeys) {
    for (const from of upstream.get(to) || []) {
      const b = nodeMap.get(from);
      if (b && isDone(b)) stale.push({ from: b, to: nodeMap.get(to) });
    }
  }

  // --- Open-only condensation DAG for chains and leverage (avoids double counting inside deadlocks).
  const compsOpen = stronglyConnected(openKeys, downstream).filter((c) => c.some((k) => openSet.has(k)));
  // Map key -> component id (only open keys).
  const compId = new Map();
  compsOpen.forEach((c, i) => c.forEach((k) => compId.set(k, i)));
  const compWeight = compsOpen.map((c) => c.filter((k) => openSet.has(k)).length);
  const compDown = compsOpen.map(() => new Set());
  const compUp = compsOpen.map(() => new Set());
  for (const from of openKeys) {
    for (const to of downstream.get(from) || []) {
      if (!openSet.has(to)) continue;
      const a = compId.get(from);
      const b = compId.get(to);
      if (a === undefined || b === undefined || a === b) continue;
      compDown[a].add(b);
      compUp[b].add(a);
    }
  }
  // compsOpen is in reverse topological order: children (downstream) have smaller indices.
  const height = new Array(compsOpen.length).fill(0);
  const nextHop = new Array(compsOpen.length).fill(-1);
  for (let i = 0; i < compsOpen.length; i++) {
    let best = 0;
    let bestJ = -1;
    for (const j of compDown[i]) {
      if (height[j] > best) {
        best = height[j];
        bestJ = j;
      }
    }
    height[i] = compWeight[i] + best;
    nextHop[i] = bestJ;
  }
  // Longest chains start from components with no open upstream blockers.
  const chainStarts = compsOpen.map((_, i) => i).filter((i) => compUp[i].size === 0 || (compUp[i].size > 0 && compDown[i].size === 0 && false));
  const chains = [];
  const seenChainKeys = new Set();
  const buildChain = (startIdx) => {
    const keys = [];
    let cur = startIdx;
    const guard = new Set();
    while (cur !== -1 && !guard.has(cur)) {
      guard.add(cur);
      // pick a deterministic representative order for keys inside comp (blocker first = upstream-most)
      const inComp = compsOpen[cur].filter((k) => openSet.has(k));
      inComp.sort((a, b) => {
        const da = (upstream.get(a) || new Set()).size;
        const db = (upstream.get(b) || new Set()).size;
        return da - db || a.localeCompare(b);
      });
      keys.push(...inComp);
      cur = nextHop[cur];
    }
    return keys;
  };
  const candidateStarts = (chainStarts.length ? chainStarts : compsOpen.map((_, i) => i)).slice().sort((a, b) => height[b] - height[a]);
  for (const s of candidateStarts) {
    const keys = buildChain(s);
    const sig = keys.join('>');
    if (keys.length < 2 || seenChainKeys.has(sig)) continue;
    seenChainKeys.add(sig);
    chains.push({
      keys,
      length: keys.length,
      items: keys.map((k) => nodeMap.get(k)).filter(Boolean),
      label: keys.join(' → '),
      origin: nodeMap.get(keys[0]),
      tail: nodeMap.get(keys[keys.length - 1]),
    });
    if (chains.length >= 5) break;
  }
  chains.sort((a, b) => b.length - a.length);

  // --- Leverage: how many open items each open item transitively blocks (unique, excluding itself).
  const reach = compsOpen.map(() => null);
  // reverse topological (i increasing visits children first)
  for (let i = 0; i < compsOpen.length; i++) {
    const set = new Set();
    for (const j of compDown[i]) {
      if (!reach[j]) continue;
      for (const x of reach[j]) set.add(x);
      for (const x of compsOpen[j]) if (openSet.has(x)) set.add(x);
    }
    reach[i] = set;
  }
  const leverage = [];
  for (const key of openKeys) {
    const ci = compId.get(key);
    if (ci === undefined) continue;
    const inside = compsOpen[ci].length > 1 ? compsOpen[ci].length - 1 : 0;
    const count = (reach[ci]?.size || 0) + inside;
    if (count > 0) leverage.push({ key, node: nodeMap.get(key), unblocks: count });
  }
  leverage.sort((a, b) => b.unblocks - a.unblocks || a.key.localeCompare(b.key));

  // --- Unassigned open blockers (block at least one open item).
  const unassigned = [];
  for (const key of openKeys) {
    const n = nodeMap.get(key);
    if (n.assignee) continue;
    const blocked = [...(downstream.get(key) || [])].filter((k) => openSet.has(k));
    if (blocked.length > 0) unassigned.push({ key, node: n, blockedCount: blocked.length, blocks: blocked });
  }
  unassigned.sort((a, b) => b.blockedCount - a.blockedCount || a.key.localeCompare(b.key));

  // --- Idle blocked items (open, blocked, untouched for 14+ days).
  const now = Date.now();
  const idleBlocked = [];
  for (const key of openKeys) {
    const n = nodeMap.get(key);
    const openBlockers = [...(upstream.get(key) || [])].filter((k) => openSet.has(k) && !deadlockByKey.has(k));
    if (openBlockers.length === 0 || !n.updated) continue;
    const days = Math.floor((now - new Date(n.updated).getTime()) / 86400000);
    if (days >= 14) idleBlocked.push({ key, node: n, days });
  }
  idleBlocked.sort((a, b) => b.days - a.days);

  const openBlocked = openKeys.filter((k) => [...(upstream.get(k) || [])].some((b) => openSet.has(b)));
  const deadlockedOpenKeys = new Set(deadlocks.flatMap((d) => d.openKeys));

  const counts = {
    scanned: projectNodes.length,
    totalNodes: allKeys.length,
    edges: [...downstream.values()].reduce((a, s) => a + s.size, 0),
    openBlocked: openBlocked.length,
    deadlocks: deadlocks.length,
    deadlockedItems: deadlockedOpenKeys.size,
    staleLinks: stale.length,
    unassignedBlockers: unassigned.length,
    longestChain: chains.length ? chains[0].length : 0,
    idleBlocked: idleBlocked.length,
  };

  let verdict = 'clear';
  if (deadlocks.length > 0) verdict = 'tangled';
  else if (openBlocked.length > 0 || stale.length > 0) verdict = 'waiting';

  return {
    projectKey,
    projectName,
    verdict,
    counts,
    deadlocks,
    deadlockByKey,
    chains,
    stale,
    unassigned,
    leverage,
    idleBlocked,
    openBlocked,
    nodeMap,
    upstream,
    downstream,
    openSet,
  };
}

/**
 * Per-issue view used by the Jira issue panel, agent and MCP.
 */
export function analyseIssue(report, issueKey) {
  const { nodeMap, upstream, downstream, openSet, deadlockByKey } = report;
  const node = nodeMap.get(issueKey);
  if (!node) return null;
  const keyOf = (k) => nodeMap.get(k);
  const blockers = [...(upstream.get(issueKey) || [])].map(keyOf).filter(Boolean);
  const blocking = [...(downstream.get(issueKey) || [])].map(keyOf).filter(Boolean);
  const openBlockers = blockers.filter((b) => openSet.has(b.key) && !deadlockByKey.has(b.key));
  const doneBlockers = blockers.filter((b) => !openSet.has(b.key));
  const openBlocking = blocking.filter((b) => openSet.has(b.key));
  const deadlock = deadlockByKey.get(issueKey) || null;

  // Upstream wait chain (levels): level 0 = direct blockers, level 1 = their blockers, ...
  const levels = [];
  let frontier = blockers.map((b) => b.key);
  const visited = new Set([issueKey]);
  for (let depth = 0; depth < 3 && frontier.length; depth++) {
    const unique = [...new Set(frontier)].filter((k) => !visited.has(k)).map(keyOf).filter(Boolean);
    unique.forEach((n) => visited.add(n.key));
    if (!unique.length) break;
    levels.push(unique);
    frontier = unique.flatMap((n) => [...(upstream.get(n.key) || [])]);
  }

  // Transitive downstream count.
  let unblocks = 0;
  {
    const seen = new Set();
    const stack = [...(downstream.get(issueKey) || [])];
    while (stack.length) {
      const k = stack.pop();
      if (seen.has(k)) continue;
      seen.add(k);
      for (const nxt of downstream.get(k) || []) stack.push(nxt);
    }
    unblocks = [...seen].filter((k) => openSet.has(k)).length;
  }

  return {
    issue: node,
    isOpen: openSet.has(issueKey),
    blockedBy: blockers,
    openBlockers,
    doneBlockers,
    blocking,
    openBlocking,
    deadlock,
    levels,
    unblocks,
    isBlocked: openBlockers.length > 0,
  };
}
