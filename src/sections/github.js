import { indent } from '../render.js';
import { errMessage, requestJson, run } from '../util.js';

const GRAPHQL_URL = 'https://api.github.com/graphql';
const SEARCH_COMMITS_URL = 'https://api.github.com/search/commits';

/**
 * Counts come from the search APIs rather than from `contributionsCollection`.
 * `contributionsCollection` honours the account's "include private contributions on my
 * profile" setting, so on an account with that setting off it reports zeros plus a
 * `restrictedContributionsCount` — useless for someone whose work is mostly private.
 * The search APIs honour the token's `repo` scope instead and see private work.
 * We still fetch `contributionsCollection` in the same round trip so `--json` keeps it
 * and so we can warn when contributions are restricted.
 */
const QUERY = `query($from:DateTime!,$to:DateTime!,$opened:String!,$merged:String!,$reviewed:String!,$issues:String!){
  viewer{
    login
    contributionsCollection(from:$from,to:$to){
      totalCommitContributions
      totalPullRequestContributions
      totalPullRequestReviewContributions
      totalIssueContributions
      restrictedContributionsCount
    }
  }
  prsOpened: search(query:$opened,type:ISSUE,first:0){issueCount}
  prsMerged: search(query:$merged,type:ISSUE,first:0){issueCount}
  reviews:   search(query:$reviewed,type:ISSUE,first:0){issueCount}
  issues:    search(query:$issues,type:ISSUE,first:0){issueCount}
}`;

export function searchQueries(sinceDate) {
  return {
    opened: `is:pr author:@me created:>=${sinceDate}`,
    merged: `is:pr author:@me merged:>=${sinceDate}`,
    reviewed: `is:pr reviewed-by:@me -author:@me updated:>=${sinceDate}`,
    issues: `is:issue author:@me created:>=${sinceDate}`,
  };
}

/** ISO date (YYYY-MM-DD) `days` before `now`. */
export function sinceDate(days, now = new Date()) {
  return new Date(now.getTime() - days * 86400000).toISOString().slice(0, 10);
}

export function parseGitHub(graphql, commitSearch) {
  const v = graphql?.data?.viewer;
  if (!v) {
    const msg = graphql?.errors?.[0]?.message;
    throw new Error(msg ? `GitHub API error: ${msg}` : 'GitHub API returned no viewer data');
  }
  const c = v.contributionsCollection ?? {};
  return {
    login: v.login ?? null,
    commits: typeof commitSearch?.total_count === 'number' ? commitSearch.total_count : null,
    prsOpened: graphql.data.prsOpened?.issueCount ?? null,
    prsMerged: graphql.data.prsMerged?.issueCount ?? null,
    reviews: graphql.data.reviews?.issueCount ?? null,
    issues: graphql.data.issues?.issueCount ?? null,
    contributionsCollection: {
      commits: c.totalCommitContributions ?? null,
      pullRequests: c.totalPullRequestContributions ?? null,
      reviews: c.totalPullRequestReviewContributions ?? null,
      issues: c.totalIssueContributions ?? null,
      restricted: c.restrictedContributionsCount ?? 0,
    },
  };
}

async function ghToken(exec) {
  const res = await exec('gh', ['auth', 'token'], { timeout: 5000 });
  if (res.reason === 'not installed') {
    throw new Error('GitHub CLI not found — install it and run `gh auth login`');
  }
  const token = res.stdout.trim();
  if (!res.ok || !token) throw new Error('GitHub CLI is not authenticated — run `gh auth login`');
  return token;
}

export async function collectGitHub({
  days = 7,
  exec = run,
  request = requestJson,
  now = () => new Date(),
  timeout = 8000,
} = {}) {
  try {
    const token = await ghToken(exec);
    const to = now();
    const from = new Date(to.getTime() - days * 86400000);
    const since = sinceDate(days, to);
    const q = searchQueries(since);
    const body = JSON.stringify({
      query: QUERY,
      variables: {
        from: from.toISOString(),
        to: to.toISOString(),
        opened: q.opened,
        merged: q.merged,
        reviewed: q.reviewed,
        issues: q.issues,
      },
    });
    const headers = {
      Authorization: `Bearer ${token}`,
      'User-Agent': 'hud',
      'Content-Type': 'application/json',
      Accept: 'application/vnd.github+json',
    };

    const [gql, commits] = await Promise.all([
      request(GRAPHQL_URL, { method: 'POST', headers, body, timeout }),
      requestCommits(request, headers, since, timeout),
    ]);
    if (gql.status === 401) throw new Error('GitHub token rejected — run `gh auth login`');
    if (gql.status !== 200) throw new Error(`GitHub API returned HTTP ${gql.status}`);

    return { days, ...parseGitHub(gql.json, commits) };
  } catch (err) {
    return { days, error: errMessage(err) };
  }
}

async function requestCommits(request, headers, since, timeout) {
  // The commit search needs the login baked into the query; `author:@me` is not supported
  // there, so we ask for the viewer's own commits by the `author-date` window and let the
  // API scope it to what the token can see.
  const url = `${SEARCH_COMMITS_URL}?q=${encodeURIComponent(`author:@me author-date:>=${since}`)}&per_page=1`;
  const res = await request(url, { method: 'GET', headers, timeout });
  return res.status === 200 ? res.json : null;
}

export function formatGitHub(section) {
  const lines = [`GitHub activity (last ${section.days} day${section.days === 1 ? '' : 's'})`];
  if (section.loading && section.commits == null && !section.error) {
    return [...lines, ...indent(['— loading…'])];
  }
  if (section.error) return [...lines, ...indent([`— ${section.error}`])];

  const who = section.login ? ` as ${section.login}` : '';
  lines[0] = `GitHub activity (last ${section.days} day${section.days === 1 ? '' : 's'})${who}`;
  const rows = [
    ['Commits', section.commits],
    ['PRs opened', section.prsOpened],
    ['PRs merged', section.prsMerged],
    ['Reviews given', section.reviews],
    ['Issues opened', section.issues],
  ];
  const width = Math.max(...rows.map(([l]) => l.length));
  for (const [label, value] of rows) {
    lines.push(...indent([`${label.padEnd(width)}  ${value === null ? '—' : value}`]));
  }
  if (section.contributionsCollection?.restricted > 0) {
    lines.push(
      ...indent([
        `note: ${section.contributionsCollection.restricted} private contributions are hidden on your GitHub profile;`,
        '      counts above come from the search API, which sees them.',
      ]),
    );
  }
  return lines;
}

export function githubOk(section) {
  return !section.error && !section.loading;
}
