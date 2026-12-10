import type { PluginCatalogEntry, PluginSource } from '../../shared/plugins.js';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

/** Local hints only. Installation and publication still use the normal Plugins flow. */
export function detectedStudioPlugins(): ReadonlySet<string> {
  const detected = new Set<string>();
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA;
    if (local && existsSync(path.join(local, 'Roblox', 'mcp.bat'))) detected.add('roblox-studio');
    const folders = [process.env.ProgramW6432, process.env.ProgramFiles]
      .filter((folder): folder is string => !!folder);
    for (const root of new Set(folders)) {
      const foundation = path.join(root, 'Blender Foundation');
      if (!existsSync(foundation)) continue;
      try {
        if (readdirSync(foundation, { withFileTypes: true }).some(entry => entry.isDirectory() &&
          /^Blender(?:\s|$)/i.test(entry.name) && existsSync(path.join(foundation, entry.name, 'blender.exe'))))
          detected.add('blender');
      } catch { /* A missing or inaccessible folder provides no installation evidence. */ }
    }
  } else if (process.platform === 'darwin') {
    if (existsSync('/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP')) detected.add('roblox-studio');
    if (existsSync('/Applications/Blender.app/Contents/MacOS/Blender')) detected.add('blender');
  }
  const executable = process.platform === 'win32' ? 'blender.exe' : 'blender';
  if ((process.env.PATH ?? '').split(path.delimiter).some(folder =>
    path.isAbsolute(folder) && existsSync(path.join(folder, executable)))) detected.add('blender');
  return detected;
}

// PowerShell resolves the official Windows launcher without cmd.exe's nested quoting.
const launchStudio = "& (Join-Path $env:LOCALAPPDATA 'Roblox\\mcp.bat'); exit $LASTEXITCODE";
const robloxStudio: PluginCatalogEntry = {
  id: 'roblox-studio',
  name: 'Roblox Studio',
  description: 'Read and edit your Roblox Studio project and run playtests through the official Studio MCP server.',
  icon: 'custom',
  color: '#c9adff',
  source: process.platform === 'win32'
    ? { kind: 'command', command: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(launchStudio, 'utf16le').toString('base64')] }
    : { kind: 'command', command: '/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP' },
  homepage: 'https://create.roblox.com/docs/pt-br/studio/mcp',
  license: 'Roblox Studio terms',
  fields: [],
  tools: ['list_roblox_studios', 'script_read', 'multi_edit', 'start_stop_play', 'get_console_output'],
  instructions: [
    'Open your project in Roblox Studio. In Assistant → … → Manage MCP Servers, turn on Enable Studio as MCP server.',
    'Keep Roblox Studio open and connect here. Enable the Studio tools you want to use in SpikerGPT.',
  ],
};

/** Reviewed upstream recipes; versions are pinned until an explicit update. Icons are original SpikerGPT artwork. */
export const pluginCatalog: PluginCatalogEntry[] = [
  {
    id: 'github-mcp',
    name: 'GitHub MCP',
    description: 'Sign in to GitHub to create repositories, edit files and open pull requests.',
    icon: 'custom',
    color: '#c9adff',
    source: { kind: 'github-account' },
    homepage: 'https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app',
    license: 'Built into SpikerGPT',
    fields: [{ key: 'clientId', label: 'GitHub OAuth Client ID' }],
    tools: ['github_list_repositories', 'github_get_file', 'github_create_repository', 'github_write_file', 'github_create_branch', 'github_create_pull_request'],
    instructions: [
      'Register a GitHub OAuth App, enable Device Flow and paste its Client ID. A Client Secret is unnecessary.',
      'Choose a permission level. Low can read and write public repositories. High also allows private repositories you can access.',
      'Click Sign in and enter the code shown here on GitHub. Changing the level requires a fresh sign-in.',
    ],
  },
  {
    id: 'blender',
    name: 'Blender MCP',
    description: 'Create and inspect 3D scenes through the community Blender addon.',
    icon: 'blender',
    color: '#e87932',
    source: { kind: 'python', package: 'blender-mcp', version: '1.9.1', command: 'blender-mcp' },
    homepage: 'https://github.com/ahujasid/blender-mcp',
    license: 'MIT',
    fields: [
      { key: 'BLENDER_PORT', label: 'Blender MCP port', placeholder: '9876' },
      { key: 'BLENDERMCP_ADDONS_DIR', label: 'Blender add-ons folder (optional)', placeholder: 'Use the Blender scripts/addons folder for portable installations.' }
    ],
    tools: ['get_scene_info', 'get_object_info', 'get_viewport_screenshot', 'execute_blender_code'],
    instructions: [
      'Install this plugin. SpikerGPT provides uv and Python automatically if they are missing.',
      'Then install the Blender addon: run uvx blender-mcp==1.9.1 install-addon in a terminal (needs uv on your PATH), or install addon.py from the source repository.',
      'In Blender: Preferences → Add-ons → enable Interface: MCP for Blender. Press N in the 3D viewport, open MCP for Blender, and click Start MCP Server.',
      'Restart this plugin. Ready requires tool discovery and a successful read-only scene probe.',
    ],
  },
  {
    id: 'memory',
    name: 'Knowledge Memory',
    description: 'A persistent local knowledge graph for your conversations.',
    icon: 'memory',
    color: '#9b7bd9',
    source: { kind: 'npm', package: '@modelcontextprotocol/server-memory', version: '2026.8.31' },
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/main/src/memory',
    license: 'MIT / Apache-2.0; see upstream notices',
    fields: [],
    tools: ['create_entities', 'create_relations', 'add_observations', 'read_graph', 'search_nodes'],
    instructions: [
      'Install Node.js 20+ from https://nodejs.org/.',
      'Memory data survives plugin updates in a separate data directory. Uninstall removes its local data. Enable only the tools you want exposed.',
    ],
  },
  {
    id: 'playwright',
    name: 'Playwright Browser',
    description: 'Browser automation from Microsoft’s Playwright MCP server.',
    icon: 'playwright',
    color: '#45a66b',
    source: { kind: 'npm', package: '@playwright/mcp', version: '0.0.80' },
    homepage: 'https://github.com/microsoft/playwright-mcp',
    license: 'Apache-2.0',
    fields: [],
    tools: ['browser_navigate', 'browser_snapshot', 'browser_click', 'browser_fill_form', 'browser_tabs', 'browser_take_screenshot'],
    instructions: [
      'Install Node.js 20+ and Google Chrome.',
      'This integration launches its own browser. External processes have your operating-system permissions.',
    ],
  },
  {
    id: 'fetch',
    name: 'Web Fetch',
    description: 'Fetch web pages and convert their content for model consumption.',
    icon: 'fetch',
    color: '#498edb',
    // Upstream now constrains its own SDK to mcp>=1.29.0,<2.
    source: { kind: 'python', package: 'mcp-server-fetch', version: '2026.8.18', command: 'mcp-server-fetch' },
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/main/src/fetch',
    license: 'MIT',
    fields: [],
    tools: ['fetch'],
    instructions: ['SpikerGPT provides uv and Python automatically if they are missing.', 'This server can make network requests as your user account.'],
  },
  {
    id: 'heygen',
    name: 'HeyGen Video',
    description: 'Create avatar videos, generate speech and translate existing videos.',
    icon: 'heygen',
    color: '#8764d8',
    source: { kind: 'remote', url: 'https://mcp.heygen.com/mcp/v1/', auth: 'oauth' },
    homepage: 'https://developers.heygen.com/mcp/overview',
    license: 'Hosted service terms',
    fields: [],
    tools: ['Create avatar videos', 'Create avatars', 'Generate speech', 'Translate videos', 'Check video progress'],
    instructions: [
      'Connect, then sign in to your HeyGen account in the browser.',
      'Available operations depend on your account and the access you approve. HeyGen service terms and usage charges apply.',
    ],
  },
  {
    id: 'recraft',
    name: 'Recraft Design',
    description: 'Create vector artwork, edit images, remove backgrounds and build reusable styles.',
    icon: 'recraft',
    color: '#ce7952',
    source: { kind: 'remote', url: 'https://mcp.recraft.ai/mcp', auth: 'oauth' },
    homepage: 'https://www.recraft.ai/docs/mcp-reference/remote-server',
    license: 'Hosted service terms',
    fields: [],
    tools: ['Generate raster and vector images', 'Vectorize images', 'Remove or replace backgrounds', 'Upscale images', 'Create custom styles'],
    instructions: [
      'Connect, then sign in to your Recraft account in the browser.',
      'This is the maintained hosted service, replacing the discontinued local MCP package. Recraft service terms and usage charges apply.',
    ],
  },
  {
    id: 'unity',
    name: 'Unity Editor',
    description: 'Create scenes, edit GameObjects and materials, and run tests in your Unity Editor.',
    icon: 'unity',
    color: '#668da0',
    source: { kind: 'python', package: 'mcpforunityserver', version: '10.2.0', command: 'mcp-for-unity', args: ['--transport', 'stdio'] },
    homepage: 'https://github.com/CoplayDev/unity-mcp',
    license: 'MIT',
    fields: [],
    tools: ['manage_scene', 'manage_gameobject', 'manage_material', 'run_tests', 'read_console'],
    instructions: [
      'Install Unity 2021.3 LTS or newer. SpikerGPT provides uv and Python automatically if they are missing.',
      'In Unity Package Manager, add https://github.com/CoplayDev/unity-mcp.git?path=/MCPForUnity#v10.2.0. Open Window → MCP for Unity and select stdio transport.',
      'Keep the Unity project open while using these tools. This community integration is maintained by Coplay/Aura and is not affiliated with Unity Technologies.',
    ],
  },
  ...(['win32', 'darwin'].includes(process.platform) ? [robloxStudio] : []),
];

/** Reviewed notices belong to an exact distribution, never every version of a package. */
export function reviewedPluginLicense(source: PluginSource, fallback: string): string {
  return pluginCatalog.find(recipe => recipe.source.kind === source.kind &&
    recipe.source.package === source.package && recipe.source.version === source.version &&
    (source.kind === 'npm' || source.kind === 'python'))?.license ?? fallback;
}
