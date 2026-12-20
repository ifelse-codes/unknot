// Offline unit tests for the pure blocker-graph analysis (no Forge runtime needed).
// Run: npm test   (uses fixtures captured from a live Codegeist dev site with One Atlas demo data)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { normaliseIssue, buildGraph, analyseProject, analyseIssue, stronglyConnected } from '../src/lib/analysis.mjs';

const fixture = (name) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url)));
const siteUrl = 'https://example.atlassian.net';

function reportFromIssues(issues, projectKey, projectName) {
  const nodes = issues.map((i) => normaliseIssue(i, { inProject: true, projectKey, projectName, siteUrl }));
  const rawLinksByKey = Object.fromEntries(issues.map((i) => [i.key, i.fields?.issuelinks || []]));
  return analyseProject({ nodes, rawLinksByKey, projectKey, projectName, siteUrl });
}

test('link direction: outwardIssue means this issue blocks it, inwardIssue means it blocks this issue', () => {
  const nodes = [
    normaliseIssue({ key: 'T-1', id: '1', fields: { summary: 'A', status: { name: 'To Do', statusCategory: { key: 'new' } } } }, { siteUrl }),
    normaliseIssue({ key: 'T-2', id: '2', fields: { summary: 'B', status: { name: 'To Do', statusCategory: { key: 'new' } } } }, { siteUrl }),
    normaliseIssue({ key: 'T-3', id: '3', fields: { summary: 'C', status: { name: 'To Do', statusCategory: { key: 'new' } } } }, { siteUrl }),
  ];
  const links = {
    'T-1': [{ type: { name: 'Blocks' }, outwardIssue: { key: 'T-2', fields: { summary: 'B' } } }],
    'T-3': [{ type: { name: 'Blocks' }, inwardIssue: { key: 'T-2', fields: { summary: 'B' } } }],
  };
  const g = buildGraph(nodes, links, { siteUrl });
  // T-1 blocks T-2 (outward on T-1); T-2 blocks T-3 (inward on T-3 => T-2 is the blocker of T-3)
  assert.deepEqual([...g.downstream.get('T-1')], ['T-2']);
  assert.deepEqual([...g.upstream.get('T-2')], ['T-1']);
  assert.deepEqual([...g.downstream.get('T-2')], ['T-3']);
  assert.deepEqual([...g.upstream.get('T-3')], ['T-2']);
  assert.equal(g.downstream.get('T-3').size, 0);
});

test('ignores non-Blocks link types', () => {
  const nodes = [
    normaliseIssue({ key: 'T-1', id: '1', fields: { summary: 'A', status: { statusCategory: { key: 'new' } } } }, { siteUrl }),
    normaliseIssue({ key: 'T-2', id: '2', fields: { summary: 'B', status: { statusCategory: { key: 'new' } } } }, { siteUrl }),
  ];
  const links = { 'T-1': [{ type: { name: 'Relates' }, outwardIssue: { key: 'T-2', fields: {} } }] };
  const g = buildGraph(nodes, links, { siteUrl });
  assert.equal(g.downstream.get('T-1').size, 0);
});

test('detects a circular wait (deadlock) and reports the cycle', () => {
  const mk = (key) => normaliseIssue({ key, id: key, fields: { summary: key, status: { name: 'To Do', statusCategory: { key: 'new' } } } }, { siteUrl });
  const nodes = [mk('X-1'), mk('X-2'), mk('X-3')];
  // X-1 blocks X-2, X-2 blocks X-3, X-3 blocks X-1
  const links = {
    'X-1': [{ type: { name: 'Blocks' }, outwardIssue: { key: 'X-2', fields: {} } }],
    'X-2': [{ type: { name: 'Blocks' }, outwardIssue: { key: 'X-3', fields: {} } }],
    'X-3': [{ type: { name: 'Blocks' }, outwardIssue: { key: 'X-1', fields: {} } }],
  };
  const report = analyseProject({ nodes, rawLinksByKey: links, projectKey: 'X', projectName: 'X', siteUrl });
  assert.equal(report.verdict, 'tangled');
  assert.equal(report.deadlocks.length, 1);
  const dl = report.deadlocks[0];
  assert.deepEqual(dl.keys, ['X-1', 'X-2', 'X-3']);
  assert.equal(dl.cycle[0], dl.cycle[dl.cycle.length - 1]);
  assert.equal(new Set(dl.cycle).size, 3);
  assert.equal(report.counts.deadlockedItems, 3);
  // Every node is in the deadlock map
  assert.ok(report.deadlockByKey.has('X-2'));
});

test('a cycle broken by a Done item is not reported as a deadlock', () => {
  const mk = (key, done) => normaliseIssue({ key, id: key, fields: { summary: key, status: { name: done ? 'Done' : 'To Do', statusCategory: { key: done ? 'done' : 'new' } } } }, { siteUrl });
  const nodes = [mk('Y-1', false), mk('Y-2', true)];
  const links = {
    'Y-1': [{ type: { name: 'Blocks' }, outwardIssue: { key: 'Y-2', fields: {} } }],
    'Y-2': [{ type: { name: 'Blocks' }, outwardIssue: { key: 'Y-1', fields: {} } }],
  };
  const report = analyseProject({ nodes, rawLinksByKey: links, projectKey: 'Y', projectName: 'Y', siteUrl });
  assert.equal(report.deadlocks.length, 0);
  // Y-1 is still linked as blocked by Y-2 (Done) => stale link
  assert.equal(report.stale.length, 1);
  assert.equal(report.stale[0].from.key, 'Y-2');
  assert.equal(report.stale[0].to.key, 'Y-1');
});

test('flags unassigned open blockers and ignores unassigned Done blockers', () => {
  const mk = (key, { done = false, assignee = null } = {}) => normaliseIssue({
    key, id: key, fields: { summary: key, assignee, status: { name: done ? 'Done' : 'To Do', statusCategory: { key: done ? 'done' : 'new' } } },
  }, { siteUrl });
  const nodes = [mk('Z-1'), mk('Z-2'), mk('Z-3', { done: true }), mk('Z-4')];
  const links = {
    'Z-1': [{ type: { name: 'Blocks' }, outwardIssue: { key: 'Z-4', fields: {} } }], // unassigned open blocker
    'Z-2': [{ type: { name: 'Blocks' }, outwardIssue: { key: 'Z-4', fields: {} } }],
    'Z-3': [{ type: { name: 'Blocks' }, outwardIssue: { key: 'Z-4', fields: {} } }], // done -> stale, not unassigned
  };
  const report = analyseProject({ nodes, rawLinksByKey: links, projectKey: 'Z', projectName: 'Z', siteUrl });
  assert.deepEqual(report.unassigned.map((u) => u.key).sort(), ['Z-1', 'Z-2']);
  assert.equal(report.stale.length, 1);
});

test('one-hop check: Strongly connected components are partitioned correctly', () => {
  const down = new Map([['a', new Set(['b'])], ['b', new Set(['c', 'a'])], ['c', new Set(['b'])], ['d', new Set()]]);
  const comps = stronglyConnected(['a', 'b', 'c', 'd'], down);
  const sizes = comps.map((c) => c.length).sort();
  assert.deepEqual(sizes, [1, 3]);
});

test('MOBL fixture (One Atlas demo data): 3-deep chain, no deadlock, MOBL-12 is the top blockage point', () => {
  const { issues } = fixture('MOBL');
  const report = reportFromIssues(issues, 'MOBL', 'Mobile Dev');
  assert.equal(report.verdict, 'waiting');
  assert.equal(report.counts.deadlocks, 0);
  assert.ok(report.counts.scanned >= 50);
  assert.deepEqual(report.chains[0].keys, ['MOBL-40', 'MOBL-43', 'MOBL-47']);
  assert.equal(report.chains[0].length, 3);
  assert.equal(report.leverage[0].key, 'MOBL-12');
  assert.equal(report.leverage[0].unblocks, 5);
});

test('MOBL fixture: issue-centred view for MOBL-43', () => {
  const { issues } = fixture('MOBL');
  const report = reportFromIssues(issues, 'MOBL', 'Mobile Dev');
  const view = analyseIssue(report, 'MOBL-43');
  assert.equal(view.issue.key, 'MOBL-43');
  assert.deepEqual(view.openBlockers.map((b) => b.key), ['MOBL-40']);
  assert.deepEqual(view.openBlocking.map((b) => b.key), ['MOBL-47']);
  assert.equal(view.deadlock, null);
  assert.equal(view.isBlocked, true);
  assert.deepEqual(view.levels[0].map((n) => n.key), ['MOBL-40']);
});

test('ALL-LINKED fixture: stale link and unassigned blockers found across projects', () => {
  const { issues } = fixture('ALL-LINKED');
  const report = reportFromIssues(issues, 'ALL', 'All projects');
  assert.ok(report.stale.some((s) => s.to.key === 'ENGS-29' && s.from.key === 'DESIGN-6'));
  assert.ok(report.unassigned.some((u) => u.key === 'DESIGN-5' || u.key === 'DESIGN-7'));
});
