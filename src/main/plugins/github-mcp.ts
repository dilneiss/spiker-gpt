import { setTimeout as delay } from 'node:timers/promises';
import type { Client } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';

export const GITHUB_PLUGIN = 'github-mcp';
export const GITHUB_TOKEN = 'github-device-grant';
export type GitHubLevel = 'low' | 'high';
type Grant = { clientId: string; level: GitHubLevel; token: string };

const github = 'https://github.com';
const api = 'https://api.github.com';
const scopeFor = (level: GitHubLevel) => level === 'high' ? 'repo' : 'public_repo';
const exactScope = (scope: string | null, level: GitHubLevel) => scope?.trim() === scopeFor(level);

export function githubSettings(config: Record<string, string>): { level: GitHubLevel; clientId: string } {
  const level = config.level || 'low';
  if (level !== 'low' && level !== 'high') throw new Error('Choose a GitHub permission level.');
  const clientId = config.clientId?.trim() || process.env.SPIKERGPT_GITHUB_OAUTH_CLIENT_ID?.trim() || '';
  return { level, clientId };
}

export function readGitHubGrant(config: Record<string, string>, stored: string | null): Grant | undefined {
  if (!stored) return;
  const { level, clientId } = githubSettings(config);
  try {
    const value = JSON.parse(stored) as Partial<Grant>;
    if (clientId && value?.clientId === clientId && value.level === level && typeof value.token === 'string' &&
        /^gho_[A-Za-z0-9_]+$/.test(value.token)) return { clientId, level, token: value.token };
  } catch { /* An absent or invalid grant requires another deliberate sign-in. */ }
}

async function oauth(path: string, body: Record<string, string>, signal: AbortSignal) {
  const response = await fetch(github + path, {
    method: 'POST', body: new URLSearchParams(body), headers: { accept: 'application/json' },
    redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)])
  });
  if (!response.ok) throw new Error('GitHub authorization failed (HTTP ' + response.status + ').');
  return await response.json() as Record<string, unknown>;
}

export async function authorizeGitHub(config: Record<string, string>, signal: AbortSignal,
  showCode: (code: string) => void, open: (url: URL) => Promise<void>): Promise<Grant> {
  const { level, clientId } = githubSettings(config);
  if (!/^[A-Za-z0-9_]{8,100}$/.test(clientId)) throw new Error('Enter the Client ID of a GitHub OAuth App with Device Flow enabled.');
  const challenge = await oauth('/login/device/code', { client_id: clientId, scope: scopeFor(level) }, signal);
  const { device_code, user_code, interval, expires_in } = challenge;
  if (typeof device_code !== 'string' || typeof user_code !== 'string' || !/^[A-Z0-9-]{4,20}$/.test(user_code) ||
      typeof interval !== 'number' || typeof expires_in !== 'number' || challenge.verification_uri !== github + '/login/device') {
    throw new Error('GitHub could not start Device Flow. Check the OAuth App settings.');
  }
  signal.throwIfAborted();
  showCode(user_code);
  await open(new URL(github + '/login/device'));
  let wait = Math.max(5, interval) * 1_000;
  const deadline = Date.now() + Math.min(900, expires_in) * 1_000;
  while (Date.now() + wait < deadline) {
    await delay(wait, undefined, { signal });
    const result = await oauth('/login/oauth/access_token', { client_id: clientId, device_code,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }, signal);
    if (result.error === 'authorization_pending') continue;
    if (result.error === 'slow_down') { wait += 5_000; continue; }
    if (typeof result.access_token !== 'string' || !/^gho_[A-Za-z0-9_]+$/.test(result.access_token)) {
      throw new Error('GitHub did not authorize this sign-in. Check the OAuth App and try again.');
    }
    if (!exactScope(typeof result.scope === 'string' ? result.scope : null, level)) {
      throw new Error('GitHub granted different permissions. Revoke the old app authorization in GitHub and sign in again.');
    }
    return { clientId, level, token: result.access_token };
  }
  throw new Error('The GitHub sign-in code expired. Start again to get another code.');
}

async function githubRequest(grant: Grant, path: string, signal: AbortSignal, method = 'GET', body?: unknown) {
  const response = await fetch(api + path, {
    method, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
    headers: { authorization: 'Bearer ' + grant.token, accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  if (!response.ok) throw new Error('GitHub API returned HTTP ' + response.status + '. Check repository access and the supplied arguments.');
  return response;
}

export async function validateGitHubGrant(grant: Grant, signal: AbortSignal): Promise<boolean> {
  try {
    const response = await githubRequest(grant, '/user', signal);
    await response.body?.cancel();
    return exactScope(response.headers.get('x-oauth-scopes'), grant.level);
  } catch {
    signal.throwIfAborted();
    return false;
  }
}

type Transport = Parameters<Client['connect']>[0];

class GitHubTransport implements Transport {
  onclose?: Transport['onclose'];
  onerror?: Transport['onerror'];
  onmessage?: Transport['onmessage'];
  peer?: GitHubTransport;

  async start() {}
  async send(message: Parameters<Transport['send']>[0]) {
    const target = this.peer;
    if (!target) throw new Error('GitHub MCP is closed.');
    queueMicrotask(() => { if (this.peer === target) target.onmessage?.(message); });
  }
  async close() {
    const target = this.peer;
    if (!target) return;
    this.peer = undefined;
    target.peer = undefined;
    this.onclose?.();
    target.onclose?.();
  }
}

const repoName = z.string().min(1).max(100).regex(/^[A-Za-z0-9_.-]+$/).refine(value => value !== '.' && value !== '..');
const ownerName = z.string().min(1).max(100).regex(/^[A-Za-z0-9][A-Za-z0-9-]*$/);
const target = { owner: ownerName, repo: repoName };
const filePath = z.string().min(1).max(1024).refine(value =>
  value.split('/').every(part => part && part !== '.' && part !== '..' && !part.includes('\\') && !/[\x00-\x1f]/.test(part)));
const ref = z.string().min(1).max(255);
const brief = z.string().min(1).max(256);
const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
const read = { readOnlyHint: true, openWorldHint: true };
const output = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
const repoUrl = (owner: string, repo: string) => '/repos/' + owner + '/' + repo;
const project = (repo: Record<string, unknown>) => ({
  full_name: repo.full_name, html_url: repo.html_url, description: repo.description, private: repo.private,
  visibility: repo.visibility, default_branch: repo.default_branch, can_push: (repo.permissions as { push?: boolean } | undefined)?.push
});

async function checkedRepo(grant: Grant, owner: string, repo: string, signal: AbortSignal) {
  const path = repoUrl(owner, repo);
  // An anonymous visibility probe cannot read a private or internal repository, even if
  // an old or externally edited OAuth grant unexpectedly acquires broader access.
  if (grant.level === 'low') {
    const publicInfo = await fetch(api + path, { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
    if (!publicInfo.ok || (await publicInfo.json() as { visibility?: string }).visibility !== 'public') {
      throw new Error('Baixa only allows public GitHub repositories.');
    }
  }
  return path;
}

export async function connectGitHubMcp(client: Client, grant: Grant) {
  const server = new McpServer({ name: 'spikergpt-github', version: '1.0.0' });
  const request = async (signal: AbortSignal, path: string, method?: string, body?: unknown) => {
    if (grant.level === 'low' && !await validateGitHubGrant(grant, signal)) {
      throw new Error('The public GitHub authorization is no longer valid. Sign in again.');
    }
    return (await githubRequest(grant, path, signal, method, body)).json();
  };
  server.registerTool('github_list_repositories', {
    description: 'List repositories accessible to the connected GitHub account, up to 30 per page.',
    inputSchema: z.object({ page: z.number().int().min(1).max(100).optional() }), annotations: read
  }, async ({ page }, { mcpReq: { signal } }) => {
    const visibility = grant.level === 'low' ? 'public' : 'all';
    const rows = await request(signal, `/user/repos?visibility=${visibility}&per_page=30&page=${page ?? 1}&sort=updated`) as Record<string, unknown>[];
    return output(rows.filter(repo => grant.level === 'high' || repo.visibility === 'public').map(project));
  });
  server.registerTool('github_get_file', {
    description: 'Read a text file or list a folder in a GitHub repository. Omit path to list the repository root.',
    inputSchema: z.object({ ...target, path: filePath.optional(), ref: ref.optional() }), annotations: read
  }, async (args, { mcpReq: { signal } }) => {
    const path = await checkedRepo(grant, args.owner, args.repo, signal);
    const suffix = args.path ? '/' + args.path.split('/').map(encodeURIComponent).join('/') : '';
    const query = args.ref ? '?' + new URLSearchParams({ ref: args.ref }) : '';
    const value = await request(signal, path + '/contents' + suffix + query);
    if (Array.isArray(value)) return output(value.slice(0, 100).map(({ path, type, sha }) => ({ path, type, sha })));
    if (value.type !== 'file' || value.encoding !== 'base64' || typeof value.content !== 'string' || value.size > 65_536) {
      throw new Error('This tool reads text files up to 64 KiB.');
    }
    const bytes = Buffer.from(value.content, 'base64');
    if (bytes.length > 65_536 || bytes.includes(0)) throw new Error('This tool reads text files up to 64 KiB.');
    return output({ path: value.path, sha: value.sha, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) });
  });
  server.registerTool('github_create_repository', {
    description: 'Create a personal GitHub repository with an initial README. Explicitly select public or private.',
    inputSchema: z.object({ name: repoName, visibility: grant.level === 'low' ? z.literal('public') : z.enum(['public', 'private']),
      description: z.string().max(350).optional() }), annotations: write
  }, async ({ name, visibility, description }, { mcpReq: { signal } }) => {
    if (grant.level === 'low' && visibility !== 'public') throw new Error('Baixa can only create public repositories.');
    return output(project(await request(signal, '/user/repos', 'POST', { name, description, private: visibility === 'private', auto_init: true })));
  });
  server.registerTool('github_write_file', {
    description: 'Commit a text file in a GitHub branch. For an existing file, supply its SHA from github_get_file.',
    inputSchema: z.object({ ...target, path: filePath, branch: ref, message: brief, text: z.string().max(65_536),
      sha: z.string().regex(/^[0-9a-f]{40}$/i).optional() }), annotations: { ...write, destructiveHint: true }
  }, async (args, { mcpReq: { signal } }) => {
    const path = await checkedRepo(grant, args.owner, args.repo, signal);
    const suffix = args.path.split('/').map(encodeURIComponent).join('/');
    const value = await request(signal, path + '/contents/' + suffix, 'PUT', {
      branch: args.branch, message: args.message, sha: args.sha, content: Buffer.from(args.text, 'utf8').toString('base64')
    });
    return output({ path: value.content?.path, sha: value.content?.sha, commit: value.commit?.sha, html_url: value.commit?.html_url });
  });
  server.registerTool('github_create_branch', {
    description: 'Create a branch using the current commit of another branch in the same GitHub repository.',
    inputSchema: z.object({ ...target, branch: ref, from: ref }), annotations: write
  }, async (args, { mcpReq: { signal } }) => {
    const path = await checkedRepo(grant, args.owner, args.repo, signal);
    const base = await request(signal, path + '/branches/' + encodeURIComponent(args.from));
    const value = await request(signal, path + '/git/refs', 'POST', { ref: 'refs/heads/' + args.branch, sha: base.commit.sha });
    return output({ ref: value.ref, sha: value.object?.sha });
  });
  server.registerTool('github_create_pull_request', {
    description: 'Open a GitHub pull request between two branches in the same repository.',
    inputSchema: z.object({ ...target, head: ref.refine(value => !value.includes(':')), base: ref, title: brief,
      body: z.string().max(16_000).optional(), draft: z.boolean().optional() }), annotations: write
  }, async ({ owner, repo, ...args }, { mcpReq: { signal } }) => {
    const path = await checkedRepo(grant, owner, repo, signal);
    const value = await request(signal, path + '/pulls', 'POST', args);
    return output({ number: value.number, html_url: value.html_url, state: value.state, draft: value.draft });
  });
  const clientSide = new GitHubTransport();
  const serverSide = new GitHubTransport();
  clientSide.peer = serverSide;
  serverSide.peer = clientSide;
  await server.connect(serverSide);
  try {
    await client.connect(clientSide, { timeout: 5_000 });
  } catch (error) {
    await server.close();
    throw error;
  }
}
