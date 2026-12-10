import { Client } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectGitHubMcp, readGitHubGrant, validateGitHubGrant } from '../src/main/plugins/github-mcp.js';

const signal = new AbortController().signal;
const low = { level: 'low', clientId: 'test-client', token: 'gho_example' } as const;
const high = { ...low, level: 'high' } as const;

afterEach(() => vi.unstubAllGlobals());

describe('GitHub MCP repository permissions', () => {
  it('rejects a saved grant for any other level or client and requires exact provider scopes', async () => {
    const saved = JSON.stringify(low);
    expect(readGitHubGrant({ clientId: low.clientId }, saved)).toEqual(low);
    expect(readGitHubGrant({ clientId: low.clientId, level: 'high' }, saved)).toBeUndefined();
    expect(readGitHubGrant({ clientId: 'another-client' }, saved)).toBeUndefined();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('{}', { headers: { 'x-oauth-scopes': 'public_repo' } }))
      .mockResolvedValueOnce(new Response('{}', { headers: { 'x-oauth-scopes': 'repo' } })));
    expect(await validateGitHubGrant(low, signal)).toBe(true);
    expect(await validateGitHubGrant(low, signal)).toBe(false);
  });

  it('blocks private creation and private file access with low permissions, and creates a public repository', async () => {
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/repos/acme/private-app')) {
        expect(new Headers(init.headers).get('authorization')).toBeNull();
        return new Response('', { status: 404 });
      }
      if (url.endsWith('/user')) return Response.json({}, { headers: { 'x-oauth-scopes': 'public_repo' } });
      expect(url).toBe('https://api.github.com/user/repos');
      expect(init.method).toBe('POST');
      expect(JSON.parse(String(init.body))).toMatchObject({ name: 'demo', private: false });
      return Response.json({ full_name: 'acme/demo', visibility: 'public', private: false });
    });
    vi.stubGlobal('fetch', fetchMock);
    const client = new Client({ name: 'test', version: '1' });
    await connectGitHubMcp(client, low);
    try {
      const tools = (await client.listTools()).tools;
      expect(tools.map(tool => tool.name)).toContain('github_write_file');
      const denied = await client.callTool({ name: 'github_get_file', arguments: { owner: 'acme', repo: 'private-app', path: 'readme.md' } });
      expect(denied.isError).toBe(true);
      try {
        const result = await client.callTool({ name: 'github_create_repository', arguments: { name: 'denied', visibility: 'private' } });
        expect(result.isError).toBe(true);
      } catch (error) { expect(String(error)).toMatch(/invalid|schema/i); }
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const created = await client.callTool({ name: 'github_create_repository', arguments: { name: 'demo', visibility: 'public' } });
      expect(created.isError).not.toBe(true);
      expect(JSON.stringify(created.content)).toContain('acme/demo');
    } finally { await client.close(); }
  });

  it('uses an authenticated private repository with high permissions', async () => {
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      expect(new Headers(init.headers).get('authorization')).toBe('Bearer gho_example');
      if (url.endsWith('/user/repos')) {
        expect(JSON.parse(String(init.body)).private).toBe(true);
        return Response.json({ full_name: 'me/private-app', visibility: 'private', private: true });
      }
      expect(url).toBe('https://api.github.com/repos/me/private-app/contents/note.txt');
      expect(init.method).toBe('PUT');
      expect(JSON.parse(String(init.body))).toMatchObject({ branch: 'main', content: 'SGVsbG8=' });
      return Response.json({ content: { path: 'note.txt' }, commit: { sha: 'commit-sha' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    const client = new Client({ name: 'test', version: '1' });
    await connectGitHubMcp(client, high);
    try {
      const created = await client.callTool({ name: 'github_create_repository', arguments: { name: 'private-app', visibility: 'private' } });
      expect(created.isError).not.toBe(true);
      const edited = await client.callTool({ name: 'github_write_file', arguments: {
        owner: 'me', repo: 'private-app', branch: 'main', path: 'note.txt', message: 'Add note', text: 'Hello'
      } });
      expect(edited.isError).not.toBe(true);
      expect(JSON.stringify(edited.content)).toContain('commit-sha');
    } finally { await client.close(); }
  });
});
