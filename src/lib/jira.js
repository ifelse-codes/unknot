// Jira REST helpers for Unknot (runs inside Forge functions; always as the signed-in user unless stated).
import api, { route } from '@forge/api';

const ISSUE_FIELDS = 'summary,status,issuetype,assignee,priority,issuelinks,parent,labels,updated,created,project';

export function assertProjectKey(projectKey) {
  if (!projectKey || !/^[A-Z][A-Z0-9_]{1,15}$/.test(String(projectKey))) {
    throw new Error(`Invalid project key: ${projectKey}`);
  }
  return String(projectKey);
}

export function assertIssueKey(issueKey) {
  if (!issueKey || !/^[A-Z][A-Z0-9_]{1,15}-\d+$/.test(String(issueKey))) {
    throw new Error(`Invalid issue key: ${issueKey}`);
  }
  return String(issueKey);
}

async function readJson(response, what) {
  if (!response.ok) {
    let detail = '';
    try { detail = (await response.text()).slice(0, 300); } catch (e) { /* ignore */ }
    throw new Error(`${what} failed (${response.status}): ${detail}`);
  }
  return response.json();
}

/**
 * Resolve a project reference coming from a human/agent: accept a project key, or search by name.
 * Returns { key, name } or null.
 */
export async function resolveProjectRef({ projectKey, projectName } = {}) {
  if (projectKey && /^[A-Za-z][A-Za-z0-9_]{1,15}$/.test(String(projectKey))) {
    try {
      const p = await getProject(String(projectKey).toUpperCase());
      return p;
    } catch (e) { /* fall through to name search */ }
  }
  const query = String(projectKey || projectName || '').trim();
  if (!query) return null;
  const res = await api.asUser().requestJira(route`/rest/api/3/project/search?query=${query}&maxResults=10`);
  if (!res.ok) return null;
  const data = await res.json();
  const values = data.values || [];
  if (!values.length) return null;
  const lower = query.toLowerCase();
  const exact = values.find((p) => (p.name || '').toLowerCase() === lower || (p.key || '').toLowerCase() === lower);
  const pick = exact || values[0];
  return { key: pick.key, name: pick.name, projectTypeKey: pick.projectTypeKey || null, style: pick.style || null };
}

/** GET /rest/api/3/project/{key} */
export async function getProject(projectKey) {
  const key = assertProjectKey(projectKey);
  const res = await api.asUser().requestJira(route`/rest/api/3/project/${key}`);
  const p = await readJson(res, 'Loading project');
  return { key: p.key, name: p.name, projectTypeKey: p.projectTypeKey || null, style: p.style || null };
}

/**
 * Search a project's issues via the new JQL search endpoint with cursor pagination.
 * Returns raw issues (REST shape) limited to `maxPages * pageSize`.
 */
export async function searchProjectIssues(projectKey, { maxPages = 4, pageSize = 100 } = {}) {
  const key = assertProjectKey(projectKey);
  const jql = `project = ${key} ORDER BY updated DESC`;
  const issues = [];
  let nextPageToken = null;
  let truncated = false;
  for (let page = 0; page < maxPages; page++) {
    const tokenPart = nextPageToken ? `&nextPageToken=${encodeURIComponent(nextPageToken)}` : '';
    // eslint-disable-next-line no-await-in-loop
    const res = await api.asUser().requestJira(
      route`/rest/api/3/search/jql?jql=${jql}&maxResults=${pageSize}&fields=${ISSUE_FIELDS}${tokenPart}`
    );
    // eslint-disable-next-line no-await-in-loop
    const data = await readJson(res, 'Searching project issues');
    issues.push(...(data.issues || []));
    if (data.isLast || !data.nextPageToken) { nextPageToken = null; break; }
    nextPageToken = data.nextPageToken;
  }
  if (nextPageToken) truncated = true;
  return { issues, truncated };
}

/** GET /rest/api/3/issue/{keyOrId}?fields=... (as the user by default; as the app inside triggers). */
export async function getIssue(keyOrId, fields = ISSUE_FIELDS, { asApp = false } = {}) {
  const ref = String(keyOrId);
  if (!/^(?:[A-Z][A-Z0-9_]{1,15}-\d+|\d+)$/.test(ref)) throw new Error(`Invalid issue reference: ${ref}`);
  const requester = asApp ? api.asApp() : api.asUser();
  const res = await requester.requestJira(route`/rest/api/3/issue/${ref}?fields=${fields}`);
  return readJson(res, `Loading issue ${ref}`);
}

/** Fetch many issues with bounded concurrency; failures become null entries. */
export async function getIssuesBestEffort(keys, fields = ISSUE_FIELDS, concurrency = 4, { asApp = false } = {}) {
  const unique = [...new Set(keys)];
  const out = [];
  for (let i = 0; i < unique.length; i += concurrency) {
    const batch = unique.slice(i, i + concurrency);
    // eslint-disable-next-line no-await-in-loop
    const settled = await Promise.allSettled(batch.map((k) => getIssue(k, fields, { asApp })));
    settled.forEach((s, idx) => out.push({ key: batch[idx], issue: s.status === 'fulfilled' ? s.value : null }));
  }
  return out;
}

export function adfDoc(content) {
  return { type: 'doc', version: 1, content };
}

export function adfParagraph(...inline) {
  return { type: 'paragraph', content: inline.filter(Boolean) };
}

export function adfText(text, marks = null) {
  const node = { type: 'text', text: String(text) };
  if (marks && marks.length) node.marks = marks;
  return node;
}

export function adfMention(accountId, displayName) {
  return { type: 'mention', attrs: { id: accountId, text: `@${displayName}` } };
}

/**
 * Post a Jira comment as the current user. `body` is an ADF document object.
 * Returns { id, url } where url points at the issue with the comment highlighted.
 */
export async function postComment(issueKey, body, { asApp = false } = {}) {
  const key = assertIssueKey(issueKey);
  const requester = asApp ? api.asApp() : api.asUser();
  const res = await requester.requestJira(route`/rest/api/3/issue/${key}/comment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ body }),
  });
  const data = await readJson(res, `Commenting on ${key}`);
  return { id: data.id || null, url: data.self || null };
}

/** Resolve the site base URL from a Forge invocation context. */
export function siteUrlFromContext(context) {
  if (context?.siteUrl) return context.siteUrl.replace(/\/$/, '');
  return '';
}
