import React from 'react';
import { Box, Inline, Stack, Text, Lozenge, Link } from '@forge/react';

export const TILE_XCSS = { borderRadius: 'border.radius.200' };

export function statusAppearance(node) {
  if (!node) return 'default';
  if (node.statusCategory === 'done') return 'success';
  if (node.statusCategory === 'indeterminate') return 'inprogress';
  return 'default';
}

export function ownerLabel(node) {
  if (!node) return 'Unknown';
  if (!node.assignee) return 'Unassigned';
  const teams = node.assigneeTeams && node.assigneeTeams.length ? ` · ${node.assigneeTeams.slice(0, 2).join(', ')}` : '';
  return `${node.assignee.displayName}${teams}`;
}

/** Human readable "3 minutes ago". */
export function timeAgo(iso) {
  if (!iso) return '';
  const sec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 45) return 'just now';
  if (sec < 3600) return `${Math.round(sec / 60)} min ago`;
  if (sec < 86400) return `${Math.round(sec / 3600)} h ago`;
  return `${Math.round(sec / 86400)} d ago`;
}

/** Horizontal blocker chain: MOBL-40 → MOBL-43 → MOBL-47 as status-coloured lozenges. */
export function ChainFlow({ keys, nodesByKey, cycle = false }) {
  return (
    <Inline space="space.050" alignBlock="center" shouldWrap>
      {keys.map((k, i) => {
        const last = i === keys.length - 1;
        const closed = cycle && last && keys[0] === k;
        return (
          <React.Fragment key={`${k}-${i}`}>
            {i > 0 && <Text color="color.text.subtle" weight="bold">→</Text>}
            <Lozenge appearance={statusAppearance(nodesByKey[k])} isBold>{k}</Lozenge>
            {closed && <Text color="color.text.subtle">↺</Text>}
          </React.Fragment>
        );
      })}
    </Inline>
  );
}

/** Compact single-line description of a work item. */
export function IssueLine({ node, strong = false, showSummary = true }) {
  if (!node) return null;
  return (
    <Inline space="space.100" alignBlock="center" shouldWrap>
      {node.url ? (
        <Link href={node.url} target="_blank" appearance="default"><Text weight="semibold">{node.key}</Text></Link>
      ) : (
        <Text weight="semibold">{node.key}</Text>
      )}
      {showSummary && <Text weight={strong ? 'semibold' : 'regular'}>{node.summary}</Text>}
      <Lozenge appearance={statusAppearance(node)}>{node.status}</Lozenge>
      <Text size="small" color="color.text.subtle">{ownerLabel(node)}</Text>
    </Inline>
  );
}

/** Small labelled metric tile. */
export function MetricTile({ label, value, hint, tone = 'neutral' }) {
  const valueColor = tone === 'critical' ? 'color.text.danger' : tone === 'warning' ? 'color.text.warning' : 'color.text';
  return (
    <Box padding="space.150" backgroundColor="color.background.neutral" xcss={TILE_XCSS}>
      <Stack space="space.025">
        <Text size="small" color="color.text.subtle">{label}</Text>
        <Text size="large" weight="bold" color={valueColor}>{String(value)}</Text>
        {hint ? <Text size="small" color="color.text.subtle">{hint}</Text> : null}
      </Stack>
    </Box>
  );
}

export function SectionTitle({ children, count }) {
  return (
    <Inline space="space.100" alignBlock="center">
      <Text weight="semibold">{children}</Text>
      {count !== undefined ? <Text size="small" color="color.text.subtle">({count})</Text> : null}
    </Inline>
  );
}
