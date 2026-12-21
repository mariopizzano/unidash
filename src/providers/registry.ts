import type { Config } from '../core/config.js';
import type { PbsProviderConfig, PveProviderConfig } from '../core/config.js';
import type { Provider } from './provider.js';
import { ProxmoxClient } from './proxmox/client.js';
import { PveAdapter } from './pve/adapter.js';
import { PbsAdapter } from './pbs/adapter.js';
import { HostAdapter } from './host/adapter.js';

function proxmoxClient(
  instance: PveProviderConfig | PbsProviderConfig,
  tokenId: string,
  secret: string,
): ProxmoxClient {
  return new ProxmoxClient({
    provider: instance.id,
    providerType: instance.type,
    baseUrl: instance.url,
    tokenId,
    secret,
    insecureTls: instance.insecureTls,
    ...(instance.caFile ? { caFile: instance.caFile } : {}),
  });
}

/** The only place where configured instances become provider objects. */
export function createProviders(cfg: Config): Provider[] {
  return cfg.providers.map((instance): Provider => {
    if (instance.type === 'ssh-host') {
      return new HostAdapter(instance.id, instance.required, instance);
    }

    const client = proxmoxClient(instance, instance.tokenId, instance.secret);
    const rwClient =
      instance.rwTokenId && instance.rwSecret
        ? proxmoxClient(instance, instance.rwTokenId, instance.rwSecret)
        : undefined;

    if (instance.type === 'pve') {
      return new PveAdapter(instance.id, instance.required, client, instance.node, rwClient);
    }

    return new PbsAdapter(
      instance.id,
      instance.required,
      client,
      instance.node,
      instance.datastores,
      rwClient,
    );
  });
}
