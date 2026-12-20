import React, { useCallback, useEffect, useMemo, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  EmptyState,
  ErrorMessage,
  Heading,
  Inline,
  LinkButton,
  LoadingButton,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Tag,
  TagGroup,
  Text,
} from '@forge/react';
import { invoke, view } from '@forge/bridge';
import { ChainFlow, IssueLine, MetricTile, SectionTitle, TILE_XCSS, timeAgo } from './shared.jsx';

const CARD_XCSS = { borderRadius: 'border.radius.200' };

function verdictBanner(report) {
  const c = report.counts;
  if (report.verdict === 'tangled') {
    return {
      appearance: 'warning',
      title: `${c.deadlocks} circular wait${c.deadlocks === 1 ? '' : 's'} found — ${c.deadlockedItems} open item${c.deadlockedItems === 1 ? '' : 's'} stuck`,
      body: `Items in a loop wait on each other, so none of them can start. Post the brief to break the loop.${c.openBlocked ? ` ${c.openBlocked} open item${c.openBlocked === 1 ? ' is' : 's are'} blocked in total.` : ''}`,
    };
  }
  if (report.verdict === 'waiting') {
    const parts = [`${c.openBlocked} open item${c.openBlocked === 1 ? '' : 's'} blocked`];
    if (c.longestChain > 1) parts.push(`deepest wait chain ${c.longestChain} deep`);
    if (c.unassignedBlockers) parts.push(`${c.unassignedBlockers} unassigned blocker${c.unassignedBlockers === 1 ? '' : 's'}`);
    if (c.staleLinks) parts.push(`${c.staleLinks} stale link${c.staleLinks === 1 ? '' : 's'}`);
    return {
      appearance: 'information',
      title: `Work is waiting on blockers — ${parts.join(' · ')}`,
      body: c.longestChain > 1
        ? 'A short chain at the top is holding up everything below it. Nudge or brief the owners at the top first.'
        : 'Each row below names the owner to nudge and the work waiting behind them.',
    };
  }
  return {
    appearance: 'success',
    title: 'Nothing is blocked',
    body: `No open blockers were found across ${c.scanned} scanned issue${c.scanned === 1 ? '' : 's'} in this project. Unknot watches new "Blocks" links and comments on an issue the moment a link creates a circular wait.`,
  };
}

const App = () => {
  const [ctx, setCtx] = useState(null);
  const [report, setReport] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(null); // id of the action in flight
  const [flash, setFlash] = useState(null); // { appearance, title, children }

  const load = useCallback(async (projectKey, force = false) => {
    setLoading(true);
    setError(null);
    try {
      const data = await invoke('getProjectReport', { projectKey, force });
      if (!data || data.ok === false) {
        setError((data && data.error) || 'Unknot could not scan this project.');
        setReport(null);
      } else {
        setReport(data);
      }
    } catch (e) {
      setError(String(e && e.message ? e.message : e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const context = await view.getContext();
        const projectKey = context?.extension?.project?.key;
        setCtx({ projectKey });
        if (projectKey) await load(projectKey, false);
        else { setError('Unknot could not determine which project this page belongs to.'); setLoading(false); }
      } catch (e) {
        setError(String(e && e.message ? e.message : e));
        setLoading(false);
      }
    })();
  }, [load]);

  const postBrief = useCallback(async (kind, id) => {
    if (!ctx?.projectKey) return;
    setBusy(`${kind}:${id}`);
    setFlash(null);
    try {
      const res = await invoke('postBrief', { projectKey: ctx.projectKey, kind, id });
      if (res && res.ok) {
        setFlash({ appearance: 'success', title: res.text || 'Brief posted to Jira.', link: res.url, linkText: res.postedTo ? `Open ${res.postedTo}` : null });
      } else {
        setFlash({ appearance: 'error', title: (res && res.error) || 'Could not post the brief.' });
      }
    } catch (e) {
      setFlash({ appearance: 'error', title: String(e && e.message ? e.message : e) });
    } finally {
      setBusy(null);
    }
  }, [ctx]);

  const nodesByKey = useMemo(() => {
    const map = {};
    if (!report) return map;
    for (const d of report.deadlocks || []) for (const it of d.items || []) map[it.key] = it;
    for (const c of report.chains || []) for (const it of c.items || []) map[it.key] = it;
    for (const s of report.stale || []) { map[s.from?.key] = s.from; map[s.to?.key] = s.to; }
    for (const u of report.unassigned || []) map[u.node?.key] = u.node;
    for (const l of report.leverage || []) map[l.node?.key] = l.node;
    for (const i of report.idleBlocked || []) map[i.node?.key] = i.node;
    return map;
  }, [report]);

  if (loading && !report) {
    return (
      <Stack space="space.200" alignBlock="center">
        <Spinner size="medium" label="Scanning blocker links" />
        <Text color="color.text.subtle">Reading Jira blocker links and Teamwork Graph context…</Text>
      </Stack>
    );
  }

  if (error) {
    return (
      <Stack space="space.200">
        <Heading size="medium">Unknot — blocker intelligence</Heading>
        <ErrorMessage>{error}</ErrorMessage>
        <Inline space="space.100">
          <Button appearance="primary" onClick={() => ctx?.projectKey && load(ctx.projectKey, true)}>Try again</Button>
        </Inline>
      </Stack>
    );
  }

  if (!report) return null;

  const c = report.counts;
  const banner = verdictBanner(report);
  const twgOk = report.twg?.status === 'ok';
  const leverageCount = (report.leverage || []).filter((l) => l.unblocks > 1).length;

  return (
    <Stack space="space.300">
      {/* Header */}
      <Inline alignBlock="center" spread="space-between" shouldWrap>
        <Stack space="space.025">
          <Heading size="medium">Unknot</Heading>
          <Text size="small" color="color.text.subtle">
            What is really blocking {report.project.name} ({report.project.key}) · scanned {timeAgo(report.generatedAt)} · {c.scanned} issues · {c.edges} "Blocks" links
          </Text>
        </Stack>
        <Button appearance="default" onClick={() => ctx?.projectKey && load(ctx.projectKey, true)}>Rescan</Button>
      </Inline>

      {/* Verdict */}
      <SectionMessage appearance={banner.appearance} title={banner.title}>
        <Text>{banner.body}</Text>
      </SectionMessage>

      {flash && (
        <SectionMessage appearance={flash.appearance === 'error' ? 'error' : 'success'} title={flash.title}>
          {flash.link ? (
            <Inline space="space.100" alignBlock="center">
              <Text>Open the issue to see the comment.</Text>
              <LinkButton href={flash.link} target="_blank" appearance="link">{flash.linkText || 'Open in Jira'}</LinkButton>
            </Inline>
          ) : null}
        </SectionMessage>
      )}

      {/* Metrics */}
      <Inline space="space.150" shouldWrap>
        <MetricTile label="Open items blocked" value={c.openBlocked} tone={c.openBlocked ? 'warning' : 'neutral'} />
        <MetricTile label="Deepest wait chain" value={c.longestChain > 1 ? `${c.longestChain} deep` : '—'} tone={c.longestChain > 2 ? 'warning' : 'neutral'} />
        <MetricTile label="Single points of blockage" value={leverageCount} hint="unblock 2+ open items" />
        <MetricTile label="Unassigned blockers" value={c.unassignedBlockers} tone={c.unassignedBlockers ? 'warning' : 'neutral'} />
        <MetricTile label="Stale links" value={c.staleLinks} hint="blocked by Done work" />
      </Inline>

      {/* Findings */}
      <Tabs id="unknot-tabs">
        <TabList>
          <Tab>Wait chains ({report.chains.length})</Tab>
          <Tab>Circular waits ({report.deadlocks.length})</Tab>
          <Tab>Blockage points ({(report.leverage || []).length})</Tab>
          <Tab>Stale & unassigned ({report.stale.length + report.unassigned.length})</Tab>
          <Tab>Goals & teams</Tab>
        </TabList>

        <TabPanel>
          <Stack space="space.200">
            {report.chains.length === 0 && (
              <EmptyState
                header="No wait chains"
                description="No open item is blocked by another open item in this project right now."
              />
            )}
            {report.chains.map((ch, idx) => {
              const origin = ch.items[0];
              const tail = ch.items[ch.items.length - 1];
              const keyId = ch.keys.join('>');
              return (
                <Box key={keyId} padding="space.200" backgroundColor="color.background.neutral" xcss={CARD_XCSS}>
                  <Stack space="space.150">
                    <Inline alignBlock="center" spread="space-between" shouldWrap>
                      <Inline space="space.100" alignBlock="center">
                        <Text weight="semibold">Chain #{idx + 1}</Text>
                        <Lozenge appearance={ch.length >= 3 ? 'danger' : 'warning'} isBold>{ch.length} deep</Lozenge>
                      </Inline>
                      <Inline space="space.100" alignBlock="center">
                        <LoadingButton
                          appearance="primary"
                          isLoading={busy === `chain:${keyId}`}
                          onClick={() => postBrief('chain', keyId)}
                        >
                          Post brief on {origin.key}
                        </LoadingButton>
                        {origin.url && <LinkButton href={origin.url} target="_blank" appearance="default">Open {origin.key}</LinkButton>}
                      </Inline>
                    </Inline>
                    <ChainFlow keys={ch.keys} nodesByKey={nodesByKey} />
                    <Stack space="space.075">
                      {ch.items.map((it, i) => (
                        <Inline key={it.key} space="space.100" alignBlock="center">
                          <Text size="small" color="color.text.subtle">{i + 1}.</Text>
                          <IssueLine node={it} strong={i === 0} />
                        </Inline>
                      ))}
                    </Stack>
                    <Text size="small" color="color.text.subtle">
                      {origin.key} is at the top of this chain: everyone below is waiting on it. {tail.key} sits {ch.length - 1} hop{ch.length - 1 === 1 ? '' : 's'} downstream with no way around.
                    </Text>
                  </Stack>
                </Box>
              );
            })}
            {report.idleBlocked && report.idleBlocked.length > 0 && (
              <Stack space="space.100">
                <SectionTitle count={report.idleBlocked.length}>Blocked and idle for 14+ days</SectionTitle>
                {report.idleBlocked.map((i) => (
                  <Inline key={i.key} space="space.100" alignBlock="center" shouldWrap>
                    <IssueLine node={i.node} showSummary />
                    <Text size="small" color="color.text.subtle">idle {i.days} days</Text>
                  </Inline>
                ))}
              </Stack>
            )}
          </Stack>
        </TabPanel>

        <TabPanel>
          <Stack space="space.200">
            {report.deadlocks.length === 0 ? (
              <Stack space="space.150">
                <SectionMessage appearance="success" title="No circular waits right now">
                  <Text>No open items block each other in a loop. Unknot still guards new links: when a "Blocks" link closes a loop, it comments on the issue automatically.</Text>
                </SectionMessage>
              </Stack>
            ) : (
              report.deadlocks.map((dl) => (
                <Box key={dl.id} padding="space.200" backgroundColor="color.background.neutral" xcss={CARD_XCSS}>
                  <Stack space="space.150">
                    <Inline alignBlock="center" spread="space-between" shouldWrap>
                      <Inline space="space.100" alignBlock="center">
                        <Lozenge appearance="danger" isBold>Circular wait</Lozenge>
                        <Text weight="semibold">{dl.openKeys.length} open items stuck in a loop</Text>
                      </Inline>
                      <LoadingButton
                        appearance="primary"
                        isLoading={busy === `deadlock:${dl.id}`}
                        onClick={() => postBrief('deadlock', dl.id)}
                      >
                        Post brief on {dl.openKeys[0] || dl.keys[0]}
                      </LoadingButton>
                    </Inline>
                    <ChainFlow keys={dl.cycle} nodesByKey={nodesByKey} cycle />
                    <Stack space="space.075">
                      {dl.items.map((it) => <IssueLine key={it.key} node={it} />)}
                    </Stack>
                    <Text size="small" color="color.text.subtle">
                      Each item is waiting on the next one in {dl.cycleLabel}. Correct one of the "Blocks" links or split the work to break the loop.
                    </Text>
                  </Stack>
                </Box>
              ))
            )}
          </Stack>
        </TabPanel>

        <TabPanel>
          <Stack space="space.150">
            {report.leverage.length === 0 ? (
              <Text color="color.text.subtle">No open item is blocking other open work.</Text>
            ) : (
              <>
                <Text color="color.text.subtle">Finish one of these and the work behind it moves. Ranked by how many open items they block, directly or transitively.</Text>
                {report.leverage.map((l, i) => (
                  <Box key={l.key} padding="space.150" backgroundColor="color.background.neutral" xcss={CARD_XCSS}>
                    <Inline alignBlock="center" spread="space-between" shouldWrap>
                      <Inline space="space.150" alignBlock="center" shouldWrap>
                        <Text weight="bold" color="color.text.subtle">#{i + 1}</Text>
                        <IssueLine node={l.node} />
                      </Inline>
                      <Inline space="space.100" alignBlock="center">
                        <Lozenge appearance={l.unblocks > 2 ? 'danger' : 'warning'} isBold>blocks {l.unblocks} open item{l.unblocks === 1 ? '' : 's'}</Lozenge>
                        {l.node.url && <LinkButton href={l.node.url} target="_blank" appearance="default">Open</LinkButton>}
                      </Inline>
                    </Inline>
                  </Box>
                ))}
              </>
            )}
          </Stack>
        </TabPanel>

        <TabPanel>
          <Stack space="space.250">
            <Stack space="space.100">
              <SectionTitle count={report.stale.length}>Stale links — blocked by work that is already Done</SectionTitle>
              {report.stale.length === 0 ? (
                <Text color="color.text.subtle">None. Every blocker link points at work that is still open.</Text>
              ) : (
                report.stale.map((s) => (
                  <Box key={`${s.from.key}-${s.to.key}`} padding="space.150" backgroundColor="color.background.neutral" xcss={CARD_XCSS}>
                    <Stack space="space.075">
                      <IssueLine node={s.to} />
                      <Text size="small" color="color.text.subtle">still linked as blocked by {s.from.key} "{s.from.summary}" — {s.from.status}. Remove the link to clean up the board.</Text>
                    </Stack>
                  </Box>
                ))
              )}
            </Stack>
            <Stack space="space.100">
              <SectionTitle count={report.unassigned.length}>Unassigned blockers — nobody owns them</SectionTitle>
              {report.unassigned.length === 0 ? (
                <Text color="color.text.subtle">None. Every open blocker has an assignee.</Text>
              ) : (
                report.unassigned.map((u) => (
                  <Box key={u.key} padding="space.150" backgroundColor="color.background.neutral" xcss={CARD_XCSS}>
                    <Stack space="space.075">
                      <IssueLine node={u.node} />
                      <Text size="small" color="color.text.subtle">No assignee, holding up {u.blockedCount} open item{u.blockedCount === 1 ? '' : 's'}: {u.blocks.join(', ')}</Text>
                    </Stack>
                  </Box>
                ))
              )}
            </Stack>
          </Stack>
        </TabPanel>

        <TabPanel>
          <Stack space="space.200">
            <Inline space="space.100" alignBlock="center">
              <Lozenge appearance={twgOk ? 'success' : 'removed'} isBold>{twgOk ? 'Teamwork Graph connected' : 'Teamwork Graph unavailable'}</Lozenge>
              <Text size="small" color="color.text.subtle">Teams, people and goals are read live from Atlassian Teamwork Graph.</Text>
            </Inline>
            {!twgOk && (
              <SectionMessage appearance="warning" title="Teamwork Graph context is not available for this install">
                <Text>{report.twg?.message}</Text>
              </SectionMessage>
            )}
            {twgOk && (
              <>
                <Stack space="space.100">
                  <SectionTitle count={report.goals.length}>Goals connected to the teams behind this work</SectionTitle>
                  {report.goals.length === 0 ? (
                    <Text color="color.text.subtle">No goal links were found for the relevant teams in Teamwork Graph.</Text>
                  ) : (
                    report.goals.map((g) => (
                      <Box key={g.id || g.name} padding="space.150" backgroundColor="color.background.neutral" xcss={CARD_XCSS}>
                        <Inline alignBlock="center" spread="space-between" shouldWrap>
                          <Stack space="space.025">
                            <Text weight="semibold">{g.name}{g.key ? ` · ${g.key}` : ''}</Text>
                            <Text size="small" color="color.text.subtle">Contributed to by {g.teams.join(', ')}</Text>
                          </Stack>
                          {g.url && <LinkButton href={g.url} target="_blank" appearance="link">Open goal</LinkButton>}
                        </Inline>
                      </Box>
                    ))
                  )}
                </Stack>
                <Stack space="space.100">
                  <SectionTitle count={report.teams.length}>Teams and rosters</SectionTitle>
                  {report.teams.length === 0 ? (
                    <Text color="color.text.subtle">No teams were linked to the people on this work.</Text>
                  ) : (
                    <>
                      {report.teams.slice(0, 10).map((t) => (
                        <Box key={t.id} padding="space.150" backgroundColor="color.background.neutral" xcss={CARD_XCSS}>
                          <Stack space="space.050">
                            <Inline space="space.100" alignBlock="center" shouldWrap>
                              <Text weight="semibold">{t.displayName}</Text>
                              {t.goals && t.goals.length > 0 && <Lozenge appearance="information">{t.goals.length} goal{t.goals.length === 1 ? '' : 's'}</Lozenge>}
                            </Inline>
                            {t.description ? <Text size="small">{t.description}</Text> : null}
                            {t.members && t.members.length > 0 && (
                              <Text size="small" color="color.text.subtle">Members: {t.members.slice(0, 8).map((m) => m.name).join(', ')}{t.members.length > 8 ? '…' : ''}</Text>
                            )}
                          </Stack>
                        </Box>
                      ))}
                      {report.teams.length > 10 && (
                        <Text size="small" color="color.text.subtle">+ {report.teams.length - 10} more teams connected to people on this work.</Text>
                      )}
                    </>
                  )}
                </Stack>
              </>
            )}
          </Stack>
        </TabPanel>
      </Tabs>

      <Text size="small" color="color.text.subtlest">
        Blocker graph from Jira "Blocks" links (Jira REST + JQL) · Team and goal context from Atlassian Teamwork Graph (atlassianUserInTeams, atlassianTeamMembers + a persisted Cypher query) · Unknot runs entirely on Forge.
      </Text>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
