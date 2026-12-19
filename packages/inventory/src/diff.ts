import type { Reading } from '@peregrine/schema';
import { purlForComponent, purlForRuntime } from './purl.js';
import { compareVersions } from './version.js';

/** A component or runtime on one server, as the inventory keeps it. */
export interface InventoryItem {
  /** `ecosystem|name|location`: the same package in two applications is two items. */
  key: string;
  /** A component ecosystem from the reading, or `runtime` for Node.js, Java, PHP and the like. */
  ecosystem: string;
  name: string;
  version: string;
  /** Empty when the agent did not say where the component was found. */
  location: string;
  purl: string;
  direct: boolean | null;
  active: boolean | null;
}

export interface ProcessState {
  name: string;
  status: Reading['processes'][number]['status'];
  restarts?: number;
}

export interface Snapshot {
  components: InventoryItem[];
  processes: ProcessState[];
}

export type InventoryEvent =
  | { type: 'agent.first_reading'; details: { components: number; processes: number } }
  | { type: 'component.added' | 'component.removed'; details: ComponentDetails }
  | {
      type: 'component.version_changed';
      details: Omit<ComponentDetails, 'version'> & {
        from: string;
        to: string;
        direction: 'upgrade' | 'downgrade';
      };
    }
  | {
      type: 'process.stopped';
      details: { process: string; status: string; previousStatus: string };
    }
  | {
      type: 'process.recovered' | 'process.missing';
      details: { process: string; previousStatus: string };
    }
  | {
      type: 'process.restarted';
      details: { process: string; restarts: { from: number; to: number } };
    };

export type InventoryEventType = InventoryEvent['type'];

interface ComponentDetails {
  ecosystem: string;
  name: string;
  version: string;
  location: string;
  purl: string;
}

export function snapshotFromReading(reading: Reading): Snapshot {
  const items = new Map<string, InventoryItem>();

  for (const component of reading.components) {
    const location = component.location ?? '';
    const key = itemKey(component.ecosystem, component.name, location);
    items.set(key, {
      key,
      ecosystem: component.ecosystem,
      name: component.name,
      version: component.version,
      location,
      purl: purlForComponent(component, reading.host.os),
      direct: component.direct ?? null,
      active: component.active ?? null,
    });
  }
  for (const runtime of reading.runtimes) {
    const key = itemKey('runtime', runtime.name, '');
    items.set(key, {
      key,
      ecosystem: 'runtime',
      name: runtime.name,
      version: runtime.version,
      location: '',
      purl: purlForRuntime(runtime),
      direct: null,
      active: null,
    });
  }

  return {
    components: [...items.values()].sort((a, b) => a.key.localeCompare(b.key)),
    processes: reading.processes
      .map(({ name, status, restarts }) => ({
        name,
        status,
        ...(restarts === undefined ? {} : { restarts }),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

export function itemKey(ecosystem: string, name: string, location: string): string {
  return `${ecosystem}|${name}|${location}`;
}

/**
 * Events between two readings of the same server, components first, each group in key
 * order. Without a previous snapshot there is only `agent.first_reading`: listing every
 * component of a new server as added would drown the events that matter.
 */
export function diffSnapshots(previous: Snapshot | undefined, next: Snapshot): InventoryEvent[] {
  if (!previous) {
    return [
      {
        type: 'agent.first_reading',
        details: { components: next.components.length, processes: next.processes.length },
      },
    ];
  }
  return [
    ...diffComponents(previous.components, next.components),
    ...diffProcesses(previous.processes, next.processes),
  ];
}

function diffComponents(previous: InventoryItem[], next: InventoryItem[]): InventoryEvent[] {
  const before = new Map(previous.map((item) => [item.key, item]));
  const after = new Map(next.map((item) => [item.key, item]));
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const events: InventoryEvent[] = [];

  for (const key of keys) {
    const old = before.get(key);
    const current = after.get(key);
    if (old && !current) {
      events.push({ type: 'component.removed', details: componentDetails(old) });
    } else if (!old && current) {
      events.push({ type: 'component.added', details: componentDetails(current) });
    } else if (old && current && old.version !== current.version) {
      events.push({
        type: 'component.version_changed',
        details: {
          ecosystem: current.ecosystem,
          name: current.name,
          location: current.location,
          from: old.version,
          to: current.version,
          direction: compareVersions(current.version, old.version) >= 0 ? 'upgrade' : 'downgrade',
          purl: current.purl,
        },
      });
    }
  }
  return events;
}

function diffProcesses(previous: ProcessState[], next: ProcessState[]): InventoryEvent[] {
  const before = new Map(previous.map((p) => [p.name, p]));
  const after = new Map(next.map((p) => [p.name, p]));
  const names = [...new Set([...before.keys(), ...after.keys()])].sort();
  const events: InventoryEvent[] = [];

  for (const name of names) {
    const old = before.get(name);
    const current = after.get(name);
    // A process seen for the first time is part of the inventory, not a change worth an event.
    if (!old) continue;
    if (!current) {
      events.push({
        type: 'process.missing',
        details: { process: name, previousStatus: old.status },
      });
      continue;
    }

    const wasRunning = old.status === 'running';
    const isRunning = current.status === 'running';
    if (wasRunning && !isRunning) {
      events.push({
        type: 'process.stopped',
        details: { process: name, status: current.status, previousStatus: old.status },
      });
    } else if (!wasRunning && isRunning) {
      events.push({
        type: 'process.recovered',
        details: { process: name, previousStatus: old.status },
      });
    } else if (isRunning && (current.restarts ?? 0) > (old.restarts ?? 0)) {
      events.push({
        type: 'process.restarted',
        details: {
          process: name,
          restarts: { from: old.restarts ?? 0, to: current.restarts ?? 0 },
        },
      });
    }
  }
  return events;
}

function componentDetails(item: InventoryItem): ComponentDetails {
  return {
    ecosystem: item.ecosystem,
    name: item.name,
    version: item.version,
    location: item.location,
    purl: item.purl,
  };
}
