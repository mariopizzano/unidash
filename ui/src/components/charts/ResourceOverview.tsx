import type { Resource, Snapshot, Usage } from '../../types';
import { fmtBytes, uptimeLabel, usagePct } from '../../lib/format';
import { SemiGauge, UsageBar } from './index';

function pveNodes(snapshot: Snapshot | null, sourceId?: string): Resource[] {
  return (snapshot?.resources ?? []).filter(
    (r) =>
      r.kind === 'node' &&
      r.sourceType === 'pve' &&
      (sourceId === undefined || r.source === sourceId),
  );
}

function sumUsage(nodes: Resource[], pick: (r: Resource) => Usage | undefined): Usage | null {
  let used = 0;
  let max = 0;
  let any = false;
  for (const node of nodes) {
    const usage = pick(node);
    if (!usage) continue;
    any = true;
    used += usage.used;
    max += usage.max;
  }
  return any && max > 0 ? { used, max } : null;
}

/**
 * PVE resource overview modeled after the Proxmox "Resources" section:
 * CPU / Memory / Storage gauges plus a Nodes table with per-node usage bars.
 */
export function PveResourceSummary({
  snapshot,
  sourceId,
  onOpenNode,
}: {
  snapshot: Snapshot | null;
  sourceId?: string;
  onOpenNode?: (sourceId: string) => void;
}): JSX.Element {
  const nodes = pveNodes(snapshot, sourceId);
  const cpu = sumUsage(nodes, (n) => n.cpu);
  const mem = sumUsage(nodes, (n) => n.mem);
  const disk = sumUsage(nodes, (n) => n.disk);
  const guests = (snapshot?.resources ?? []).filter((r) => r.kind === 'ct' || r.kind === 'vm');

  if (nodes.length === 0) {
    return <p className="pmx-muted">No PVE node metrics in the current snapshot.</p>;
  }

  return (
    <div className="pve-resource-summary">
      <div className="resource-gauges-card">
        <SemiGauge
          label="CPU"
          percent={cpu ? usagePct(cpu) : null}
          caption={cpu ? `of ${Math.round(cpu.max)} CPU(s)` : 'CPU metrics unavailable'}
          tone={cpu && usagePct(cpu) >= 90 ? 'danger' : 'accent'}
        />
        <SemiGauge
          label="Memory"
          percent={mem ? usagePct(mem) : null}
          caption={mem ? `${fmtBytes(mem.used)} of ${fmtBytes(mem.max)}` : 'Memory metrics unavailable'}
          tone={mem && usagePct(mem) >= 90 ? 'danger' : 'accent'}
        />
        <SemiGauge
          label="Storage"
          percent={disk ? usagePct(disk) : null}
          caption={disk ? `${fmtBytes(disk.used)} of ${fmtBytes(disk.max)}` : 'Storage metrics unavailable'}
          tone={disk && usagePct(disk) >= 85 ? 'warn' : 'accent'}
        />
      </div>

      <div className="pmx-table-wrap">
        <table className="pmx-table pve-node-table">
          <thead>
            <tr>
              <th>Name</th>
              <th style={{ width: '110px' }}>Source</th>
              <th style={{ width: '86px' }}>Online</th>
              <th className="num" style={{ width: '74px' }}>Guests</th>
              <th style={{ width: '150px' }}>CPU usage</th>
              <th style={{ width: '150px' }}>Memory usage</th>
              <th style={{ width: '90px' }}>Uptime</th>
            </tr>
          </thead>
          <tbody>
            {nodes.map((node) => {
              const nodeGuests = guests.filter(
                (g) => g.source === node.source && (g.node === node.node || node.node === undefined),
              );
              const name = node.name;
              const content = (
                <>
                  <span className="pmx-cell-title">{name}</span>
                  {node.stale ? <span className="pmx-cell-sub">stale</span> : null}
                </>
              );
              return (
                <tr
                  key={node.uid}
                  className={onOpenNode ? 'pmx-table-click' : undefined}
                  onClick={onOpenNode ? () => onOpenNode(node.source) : undefined}
                  tabIndex={onOpenNode ? 0 : undefined}
                  onKeyDown={
                    onOpenNode
                      ? (event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            onOpenNode(node.source);
                          }
                        }
                      : undefined
                  }
                >
                  <td>{content}</td>
                  <td className="mono pmx-muted">{node.source}</td>
                  <td>
                    <span className="pmx-state">
                      <span
                        className={`dot ${node.status === 'running' ? 'dot-ok' : node.status === 'error' ? 'dot-danger' : 'dot-idle'}`}
                        aria-hidden="true"
                      />
                      {node.status === 'running' ? 'online' : node.status}
                    </span>
                  </td>
                  <td className="num mono">{nodeGuests.length}</td>
                  <td>
                    <UsageBar percent={node.cpu ? usagePct(node.cpu) : null} />
                  </td>
                  <td>
                    <UsageBar percent={node.mem ? usagePct(node.mem) : null} />
                  </td>
                  <td className="mono pmx-muted">{uptimeLabel(node.uptime)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
