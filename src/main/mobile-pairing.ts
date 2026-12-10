import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

const exec = promisify(execFile);

type ServeConfig = {
  TCP?: Record<string, { HTTPS?: boolean }>;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
  AllowFunnel?: Record<string, boolean>;
};

export function findPrivateServeUrl(value: unknown, localPort: number): string | undefined {
  if (!value || typeof value !== 'object') return;
  const status = value as ServeConfig;
  for (const [address, handler] of Object.entries(status.Web ?? {})) {
    const match = /^([a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net):(\d{1,5})$/i.exec(address);
    if (!match || status.AllowFunnel?.[address] || status.TCP?.[match[2]!]?.HTTPS !== true) continue;
    const proxy = handler?.Handlers?.['/']?.Proxy?.replace(/\/$/, '');
    if (proxy !== `http://127.0.0.1:${localPort}`) continue;
    return new URL(`https://${address}`).origin;
  }
}

export async function detectPrivateServeUrl(localPort: number): Promise<string> {
  const binary = process.platform === 'win32' ? 'tailscale.exe' : 'tailscale';
  const locations = process.platform === 'win32'
    ? [...new Set([process.env.ProgramW6432, process.env.ProgramFiles].filter((value): value is string => !!value)
      .map(value => path.join(value, 'Tailscale', binary))), binary]
    : [binary];
  for (const file of locations) {
    try {
      const { stdout } = await exec(file, ['serve', 'status', '--json'], { windowsHide: true, timeout: 3_000, maxBuffer: 256 * 1024 });
      const url = findPrivateServeUrl(JSON.parse(stdout), localPort);
      if (url) return url;
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') break;
    }
  }
  throw new Error('SpikerGPT could not find a private Tailscale Serve URL. Run the command shown here and try again.');
}
