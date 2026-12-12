// Each repository's last port (~/.floorplan/ports.json): a server tries it first, so the page's origin
// stays the same across restarts and the browser keeps what it allowed it (the microphone).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { plannerHome } from './settings.ts';

const portsFile = (): string => join(plannerHome(), 'ports.json');

function readPorts(): Record<string, number> {
  try {
    const raw = JSON.parse(readFileSync(portsFile(), 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(
      Object.entries(raw).filter(
        (entry): entry is [string, number] => Number.isInteger(entry[1]) && entry[1] > 0 && entry[1] < 65536,
      ),
    );
  } catch {
    // none yet, or broken: as if empty
    return {};
  }
}

export const rememberedPort = (root: string): number | undefined => readPorts()[root];

export function rememberPort(root: string, port: number): void {
  const ports = readPorts();
  if (ports[root] === port) return;
  ports[root] = port;
  try {
    mkdirSync(plannerHome(), { recursive: true });
    const tmp = `${portsFile()}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(ports, null, 2));
    renameSync(tmp, portsFile());
  } catch {
    // only a nicety: the next start picks any port, as before
  }
}
