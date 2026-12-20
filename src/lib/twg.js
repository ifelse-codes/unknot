// Teamwork Graph client for Unknot.
//
// Two kinds of reads:
//  1. Curated queries (typed GraphQL): a user's teams (atlassianUserInTeams), team rosters (atlassianTeamMembers).
//  2. One persisted Cypher query owned by this app: which goals each Atlassian team contributes to
//     (AtlassianTeam -[:atlassian_team_contributes_to_atlassian_goal]-> AtlassianGoal).
//
// Every operation name follows the `[company]_[operation]` shape required by the TWG GraphQL gateway.
import api from '@forge/api';
import { kvs } from '@forge/kvs';

// Persisted query registered for this app against the Teamwork Graph (see scripts/register-queries.md).
export const TEAM_GOALS_QUERY_KEY = '8eb2de88-4ed0-425a-a02f-35bfab5b2234';

const USER_TEAMS_QUERY = `query unknot_userteams($userId: ID!) {
  atlassianUserInTeams(userId: $userId, first: 20) {
    edges { node { ... on AtlassianTeam { id displayName description } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const TEAM_MEMBERS_QUERY = `query unknot_teammembers($teamAri: ID!) {
  atlassianTeamMembers(teamAri: $teamAri, first: 25) {
    edges { node { ... on AtlassianUser { name accountId } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const TEAM_GOALS_QUERY = `query unknot_teamgoals($queryKey: String!, $after: String) {
  customQuery(queryKey: $queryKey, first: 25, after: $after) {
    edges {
      node {
        columns {
          key
          value {
            __typename
            ... on CypherQueryResultListNode { nodes { id data { __typename ... on AtlassianTeam { tid: id tname: displayName } ... on AtlassianGoal { gid: id gname: name gkey: key gurl: url } } } }
            ... on CypherQueryResultNode { id data { __typename ... on AtlassianTeam { tid: id tname: displayName } ... on AtlassianGoal { gid: id gname: name gkey: key gurl: url } } }
          }
        }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

const memoryCache = new Map();

function cacheKey(parts) {
  return parts.join(':');
}

async function cached(key, ttlMs, loader) {
  const now = Date.now();
  const local = memoryCache.get(key);
  if (local && now - local.at < ttlMs) return local.value;
  try {
    const stored = await kvs.get(key);
    if (stored && typeof stored.at === 'number' && now - stored.at < ttlMs) {
      memoryCache.set(key, stored);
      return stored.value;
    }
  } catch (e) { /* cache misses are non-fatal */ }
  const value = await loader();
  const entry = { at: now, value };
  memoryCache.set(key, entry);
  try { await kvs.set(key, entry); } catch (e) { /* ignore */ }
  return value;
}

async function twgGraphQL({ query, variables, operationName, installContext }) {
  const headers = installContext ? { 'X-Query-Context': installContext } : {};
  const res = await api.asUser().requestTeamworkGraph(query, variables, operationName, null, headers);
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch (e) { throw new Error(`Teamwork Graph returned non-JSON (${res.status})`); }
  if (json.errors && json.errors.length) {
    const first = json.errors[0];
    const err = new Error(first.message || 'Teamwork Graph error');
    err.code = first.extensions?.code || first.extensions?.classification || 'TWG_ERROR';
    throw err;
  }
  return json.data || {};
}

/** Teams the given account belongs to. Returns [{ id, displayName, description }]. */
export async function getUserTeams(accountId, installContext, cloudId) {
  if (!accountId) return [];
  const key = cacheKey(['unknot', 'userteams', cloudId || 'site', accountId]);
  try {
    return await cached(key, 6 * 60 * 60 * 1000, async () => {
      const data = await twgGraphQL({
        query: USER_TEAMS_QUERY,
        variables: { userId: `ari:cloud:identity::user/${accountId}` },
        operationName: 'unknot_userteams',
        installContext,
      });
      return (data.atlassianUserInTeams?.edges || []).map((e) => e.node).filter(Boolean);
    });
  } catch (e) {
    console.log('TWG getUserTeams failed', accountId, String(e));
    return [];
  }
}

/** Roaster for an Atlassian team (filters bot accounts). */
export async function getTeamMembers(teamAri, installContext, cloudId) {
  if (!teamAri) return [];
  const key = cacheKey(['unknot', 'teammembers', cloudId || 'site', teamAri]);
  try {
    return await cached(key, 6 * 60 * 60 * 1000, async () => {
      const data = await twgGraphQL({
        query: TEAM_MEMBERS_QUERY,
        variables: { teamAri },
        operationName: 'unknot_teammembers',
        installContext,
      });
      return (data.atlassianTeamMembers?.edges || [])
        .map((e) => e.node)
        .filter((u) => u && u.accountId && !/bot\b|\[bot\]|-bot$/i.test(u.name || ''));
    });
  } catch (e) {
    console.log('TWG getTeamMembers failed', teamAri, String(e));
    return [];
  }
}

/** All team -> goal links in the graph (paginated, cached). Returns [{ team, goal }]. */
export async function getTeamGoalLinks(installContext, cloudId) {
  const key = cacheKey(['unknot', 'teamgoals', cloudId || 'site']);
  try {
    return await cached(key, 30 * 60 * 1000, async () => {
      const links = [];
      let after = null;
      for (let page = 0; page < 8; page++) {
        // eslint-disable-next-line no-await-in-loop
        const data = await twgGraphQL({
          query: TEAM_GOALS_QUERY,
          variables: { queryKey: TEAM_GOALS_QUERY_KEY, after },
          operationName: 'unknot_teamgoals',
          installContext,
        });
        const conn = data.customQuery;
        for (const edge of conn?.edges || []) {
          const row = {};
          for (const col of edge.node?.columns || []) {
            const v = col.value;
            if (v?.nodes) {
              row[col.key] = v.nodes.map((n) => n.data).filter(Boolean);
            } else if (v?.data) {
              row[col.key] = v.data;
            }
          }
          const teams = Array.isArray(row.t) ? row.t : row.t ? [row.t] : [];
          const goals = Array.isArray(row.g) ? row.g : row.g ? [row.g] : [];
          for (const t of teams) for (const g of goals) {
            if (t?.tname && g?.gname) {
              links.push({
                team: { id: t.tid, name: t.tname },
                goal: { id: g.gid, name: g.gname, key: g.gkey || null, url: g.gurl || null },
              });
            }
          }
        }
        if (!conn?.pageInfo?.hasNextPage || !conn?.pageInfo?.endCursor) break;
        after = conn.pageInfo.endCursor;
      }
      return links;
    });
  } catch (e) {
    console.log('TWG getTeamGoalLinks failed', String(e));
    throw e;
  }
}

/** True when the error looks like a missing/declined Teamwork Graph scope or feature outage. */
export function isTwgUnavailable(error) {
  const msg = String(error?.message || error || '');
  return /scope|permission|not allowlisted|not implemented|502|503|504|timeout|fetch failed|Unauthorized|403|404/i.test(msg)
    || ['TWG_ERROR', 'DATA_FETCHING_EXCEPTION'].includes(error?.code);
}
