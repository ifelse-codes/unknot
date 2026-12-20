import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ErrorMessage,
  Heading,
  Inline,
  LinkButton,
  LoadingButton,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
} from '@forge/react';
import { invoke, view } from '@forge/bridge';
import { ChainFlow, IssueLine, SectionTitle, TILE_XCSS } from './shared.jsx';

const CARD_XCSS = { borderRadius: 'border.radius.200' };

const Panel = () => {
  const [issueKey, setIssueKey] = useState(null);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState(null);
  const [flash, setFlash] = useState(null);

  const load = useCallback(async (key) => {
    setLoading(true);
    setError(null);
    try {
      const res = await invoke('getIssueReport', { issueKey: key });
      if (!res || res.ok === false) {
        setError((res && res.error) || 'Unknot could not analyse this issue.');
        setData(null);
      } else {
        setData(res);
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
        const key = context?.extension?.issue?.key;
        setIssueKey(key);
        if (key) await load(key);
        else { setError('Unknot could not read the issue key from the page context.'); setLoading(false); }
      } catch (e) {
        setError(String(e && e.message ? e.message : e));
        setLoading(false);
      }
    })();
  }, [load]);

  const nudge = useCallback(async (blockerKey) => {
    if (!issueKey) return;
    setBusyKey(blockerKey);
    setFlash(null);
    try {
      const res = await invoke('nudgeBlocker', { issueKey, blockerKey });
      if (res && res.ok) {
        setFlash({ appearance: 'success', title: res.text || 'Nudge posted.', link: res.url, linkText: `Open ${res.target?.key || blockerKey}` });
      } else {
        setFlash({ appearance: 'error', title: (res && res.error) || 'Could not post the nudge.' });
      }
    } catch (e) {
      setFlash({ appearance: 'error', title: String(e && e.message ? e.message : e) });
    } finally {
      setBusyKey(null);
    }
  }, [issueKey]);

  if (loading && !data) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="small" label="Checking blockers" />
        <Text size="small" color="color.text.subtle">Checking what blocks this issue…</Text>
      </Inline>
    );
  }
  if (error) {
    return (
      <Stack space="space.100">
        <ErrorMessage>{error}</ErrorMessage>
        <Inline><Button appearance="default" onClick={() => issueKey && load(issueKey)}>Try again</Button></Inline>
      </Stack>
    );
  }
  if (!data) return null;

  const issue = data.issue;
  const openBlockers = data.openBlockers || [];
  const doneBlockers = data.doneBlockers || [];
  const openBlocking = data.openBlocking || [];
  const goals = data.goals || [];
  const twgOk = data.twg?.status === 'ok';
  // Upstream levels flattened for a compact "full chain" strip (furthest first → this issue).
  const upstreamKeys = (data.levels || []).slice().reverse().flat().map((n) => n.key);
  const fullChainKeys = [...upstreamKeys, issue.key];

  return (
    <Stack space="space.150">
      <Inline alignBlock="center" spread="space-between">
        <Heading size="small">Unknot</Heading>
        <Button appearance="subtle" onClick={() => issueKey && load(issueKey)}>Refresh</Button>
      </Inline>

      {data.deadlock && (
        <SectionMessage appearance="warning" title={`Circular wait: ${data.deadlock.cycleLabel}`}>
          <Stack space="space.100">
            <Text size="small">These items block each other, so none of them can start. Break the loop by correcting one "Blocks" link or splitting the work.</Text>
            <ChainFlow keys={data.deadlock.cycle} nodesByKey={Object.fromEntries([...(data.deadlock.items || []), ...openBlockers, ...doneBlockers, issue].map((n) => [n.key, n]))} cycle />
          </Stack>
        </SectionMessage>
      )}

      {flash && (
        <SectionMessage appearance={flash.appearance === 'error' ? 'error' : 'success'} title={flash.title}>
          {flash.link ? (
            <Inline space="space.100" alignBlock="center">
              <Text size="small">The comment is on the issue.</Text>
              <LinkButton href={flash.link} target="_blank" appearance="link">{flash.linkText || 'Open'}</LinkButton>
            </Inline>
          ) : null}
        </SectionMessage>
      )}

      {/* Blocked by */}
      {data.isOpen && openBlockers.length > 0 && (
        <Stack space="space.100">
          <SectionTitle count={openBlockers.length}>Blocked by</SectionTitle>
          {openBlockers.map((b) => (
            <Box key={b.key} padding="space.150" backgroundColor="color.background.neutral" xcss={CARD_XCSS}>
              <Stack space="space.100">
                <IssueLine node={b} />
                <Inline alignBlock="center" spread="space-between" shouldWrap>
                  <Text size="small" color="color.text.subtle">
                    {b.assignee ? `Ask ${b.assignee.displayName} for an ETA or what is needed.` : 'No assignee — nobody is driving this blocker.'}
                  </Text>
                  <LoadingButton
                    appearance="primary"
                    isLoading={busyKey === b.key}
                    onClick={() => nudge(b.key)}
                  >
                    {b.assignee ? `Nudge ${String(b.assignee.displayName).split(' ')[0]}` : 'Ask for an owner'}
                  </LoadingButton>
                </Inline>
              </Stack>
            </Box>
          ))}
        </Stack>
      )}

      {data.isOpen && openBlockers.length === 0 && !data.deadlock && (
        <SectionMessage appearance="success" title="Nothing blocks this issue">
          <Text size="small">No open item is linked as blocking {issue.key}.</Text>
        </SectionMessage>
      )}

      {doneBlockers.length > 0 && (
        <SectionMessage appearance="information" title="Stale blocker link">
          <Text size="small">
            {doneBlockers.map((b) => `${b.key} "${b.summary}"`).join(', ')} {doneBlockers.length === 1 ? 'is' : 'are'} already Done. {issue.key} is still linked as blocked by {doneBlockers.length === 1 ? 'it' : 'them'} — removing the link reflects reality.
          </Text>
        </SectionMessage>
      )}

      {!data.isOpen && openBlocking.length > 0 && (
        <SectionMessage appearance="warning" title={`Done, but still blocking ${openBlocking.length} open item${openBlocking.length === 1 ? '' : 's'}`}>
          <Text size="small">{issue.key} is Done. The items below are still linked as blocked by it — if this work is truly finished, clearing the link frees them.</Text>
        </SectionMessage>
      )}

      {/* Blocking */}
      {openBlocking.length > 0 && (
        <Stack space="space.100">
          <SectionTitle count={openBlocking.length}>Blocking</SectionTitle>
          {openBlocking.map((b) => (
            <Box key={b.key} padding="space.150" backgroundColor="color.background.neutral" xcss={CARD_XCSS}>
              <IssueLine node={b} />
            </Box>
          ))}
        </Stack>
      )}

      {data.unblocks > 0 && (
        <Text size="small" color="color.text.subtle">
          Finishing {issue.key} transitively frees {data.unblocks} open item{data.unblocks === 1 ? '' : 's'} downstream.
        </Text>
      )}

      {upstreamKeys.length > 0 && (
        <Stack space="space.075">
          <Text size="small" weight="semibold">Wait chain</Text>
          <ChainFlow keys={fullChainKeys} nodesByKey={Object.fromEntries([...(data.levels || []).flat(), ...openBlockers, ...doneBlockers, issue].map((n) => [n.key, n]))} />
        </Stack>
      )}

      {twgOk && goals.length > 0 && (
        <Stack space="space.075">
          <Text size="small" weight="semibold">Goals connected to these teams (Teamwork Graph)</Text>
          {goals.slice(0, 3).map((g) => (
            <Inline key={g.id || g.name} space="space.100" alignBlock="center" shouldWrap>
              <Lozenge appearance="information">{g.key || 'Goal'}</Lozenge>
              <Text size="small">{g.name}</Text>
              {g.url && <LinkButton href={g.url} target="_blank" appearance="link">Open</LinkButton>}
            </Inline>
          ))}
        </Stack>
      )}

      <Text size="small" color="color.text.subtlest">
        {twgOk ? 'Blocker links from Jira · teams and goals from Teamwork Graph' : 'Blocker links from Jira · Teamwork Graph context unavailable for this install'}
      </Text>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <Panel />
  </React.StrictMode>
);
