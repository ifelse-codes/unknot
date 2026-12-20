import Resolver from '@forge/resolver';
import { getProjectReport, getIssueReport, postBrief, nudgeBlocker } from '../lib/report.js';

const resolver = new Resolver();

function ctxOf(req) {
  const c = req?.context || {};
  return {
    cloudId: c.cloudId,
    installContext: c.installContext,
    siteUrl: c.siteUrl || '',
    accountId: c.accountId,
  };
}

resolver.define('getProjectReport', async (req) => {
  const projectKey = req?.payload?.projectKey;
  try {
    const report = await getProjectReport(projectKey, ctxOf(req), { force: Boolean(req?.payload?.force) });
    return report;
  } catch (e) {
    console.log('resolver getProjectReport failed', String(e));
    return { ok: false, error: String(e.message || e).slice(0, 240) };
  }
});

resolver.define('getIssueReport', async (req) => {
  const issueKey = req?.payload?.issueKey;
  try {
    return await getIssueReport(issueKey, ctxOf(req));
  } catch (e) {
    console.log('resolver getIssueReport failed', String(e));
    return { ok: false, error: String(e.message || e).slice(0, 240) };
  }
});

resolver.define('postBrief', async (req) => {
  const { projectKey, kind, id } = req?.payload || {};
  try {
    return await postBrief({ projectKey, kind, id }, ctxOf(req));
  } catch (e) {
    console.log('resolver postBrief failed', String(e));
    return { ok: false, error: String(e.message || e).slice(0, 240) };
  }
});

resolver.define('nudgeBlocker', async (req) => {
  const { issueKey, blockerKey } = req?.payload || {};
  try {
    return await nudgeBlocker({ issueKey, blockerKey }, ctxOf(req));
  } catch (e) {
    console.log('resolver nudgeBlocker failed', String(e));
    return { ok: false, error: String(e.message || e).slice(0, 240) };
  }
});

export const handler = resolver.getDefinitions();
