// Fetch a project's issues (Jira REST search/jql) into test/fixtures/<KEY>.json for offline analysis tests.
import fs from 'node:fs';
const SITE = process.env.SITE || 'https://one-atlas-o7r8m.atlassian.net';
const auth = 'Basic ' + Buffer.from(`${process.env.ATLASSIAN_EMAIL}:${process.env.ATLASSIAN_API_TOKEN}`).toString('base64');
const key = process.argv[2] || 'MOBL';
const fields = 'summary,status,issuetype,assignee,priority,issuelinks,parent,labels,updated,created,project';
let token, issues = [];
for (let page = 0; page < 4; page++) {
  const url = `${SITE}/rest/api/3/search/jql?jql=${encodeURIComponent(`project = ${key} ORDER BY updated DESC`)}&maxResults=100&fields=${fields}${token ? `&nextPageToken=${encodeURIComponent(token)}` : ''}`;
  const r = await fetch(url, { headers: { Authorization: auth, Accept: 'application/json' } });
  if (!r.ok) { console.error('HTTP', r.status, await r.text()); process.exit(1); }
  const d = await r.json();
  issues.push(...(d.issues || []));
  if (d.isLast || !d.nextPageToken) break;
  token = d.nextPageToken;
}
fs.writeFileSync(new URL(`../test/fixtures/${key}.json`, import.meta.url), JSON.stringify({ key, fetchedAt: new Date().toISOString(), issues }, null, 1));
console.log(key, 'issues:', issues.length);
