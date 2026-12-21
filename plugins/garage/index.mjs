function baseUrl(config) {
  return String(config.url ?? '').replace(/\/+$/, '');
}

function headers(ctx) {
  return { Authorization: `Bearer ${ctx.config.adminToken}`, Accept: 'application/json' };
}

async function getJson(ctx, path, query) {
  return ctx.http.json({
    url: `${baseUrl(ctx.config)}${path}`,
    headers: headers(ctx),
    ...(query ? { query } : {}),
    timeoutMs: 10_000,
  });
}

function pick(obj, ...keys) {
  for (const key of keys) {
    if (obj && obj[key] !== undefined && obj[key] !== null) return obj[key];
  }
  return undefined;
}

function normalizeHealth(raw) {
  return {
    status: String(raw?.status ?? 'unknown'),
    knownNodes: Number(pick(raw, 'knownNodes', 'known_nodes') ?? 0),
    connectedNodes: Number(pick(raw, 'connectedNodes', 'connected_nodes') ?? 0),
    storageNodes: Number(pick(raw, 'storageNodes', 'storage_nodes') ?? 0),
    storageNodesUp: Number(pick(raw, 'storageNodesUp', 'storage_nodes_up') ?? 0),
    partitions: Number(raw?.partitions ?? 0),
    partitionsQuorum: Number(pick(raw, 'partitionsQuorum', 'partitions_quorum') ?? 0),
    partitionsAllOk: Number(pick(raw, 'partitionsAllOk', 'partitions_all_ok') ?? 0),
  };
}

function normalizeNodes(status) {
  const nodes = Array.isArray(status?.nodes) ? status.nodes : [];
  return nodes.map((node) => ({
    id: String(node?.id ?? ''),
    hostname: String(node?.hostname ?? ''),
    addr: node?.addr ? String(node.addr) : node?.address ? String(node.address) : '',
    isUp: node?.isUp === true,
    draining: node?.draining === true,
    zone: node?.role?.zone ? String(node.role.zone) : '',
    capacity: typeof node?.role?.capacity === 'number' ? node.role.capacity : null,
    garageVersion: node?.garageVersion ? String(node.garageVersion) : '',
    dataAvailable: typeof node?.dataPartition?.available === 'number' ? node.dataPartition.available : null,
    dataTotal: typeof node?.dataPartition?.total === 'number' ? node.dataPartition.total : null,
  }));
}

function normalizeBucket(bucket) {
  const globalAliases = Array.isArray(bucket?.globalAliases) ? bucket.globalAliases.map(String) : [];
  const localAliases = Array.isArray(bucket?.localAliases)
    ? bucket.localAliases.map((alias) => ({
        accessKeyId: String(alias?.accessKeyId ?? ''),
        alias: String(alias?.alias ?? ''),
      }))
    : [];
  const aliases = [...globalAliases, ...localAliases.map((alias) => alias.alias)].filter(Boolean);
  return {
    id: String(bucket?.id ?? ''),
    aliases,
    globalAliases,
    localAliases,
    created: bucket?.created ? String(bucket.created) : null,
  };
}

async function getStatus(ctx) {
  return normalizeNodes(await getJson(ctx, '/v2/GetClusterStatus'));
}

async function listBuckets(ctx) {
  const raw = await getJson(ctx, '/v2/ListBuckets', { limit: 1000 });
  return Array.isArray(raw) ? raw.map(normalizeBucket) : [];
}

async function overview(ctx) {
  const rawHealth = await getJson(ctx, '/v2/GetClusterHealth');
  const health = normalizeHealth(rawHealth);
  const [statusResult, bucketsResult] = await Promise.allSettled([
    getJson(ctx, '/v2/GetClusterStatus'),
    getJson(ctx, '/v2/ListBuckets', { limit: 1000 }),
  ]);
  const warnings = [];
  if (statusResult.status === 'rejected') warnings.push(`status: ${statusResult.reason?.message ?? statusResult.reason}`);
  if (bucketsResult.status === 'rejected') warnings.push(`buckets: ${bucketsResult.reason?.message ?? bucketsResult.reason}`);
  const nodes = statusResult.status === 'fulfilled' ? normalizeNodes(statusResult.value) : [];
  const buckets = bucketsResult.status === 'fulfilled' && Array.isArray(bucketsResult.value)
    ? bucketsResult.value.map(normalizeBucket)
    : [];
  const layoutVersion = statusResult.status === 'fulfilled' ? Number(pick(statusResult.value, 'layoutVersion', 'layout_version') ?? 0) : null;
  return {
    summary: {
      status: health.status,
      knownNodes: health.knownNodes,
      connectedNodes: health.connectedNodes,
      storageNodes: health.storageNodes,
      storageNodesUp: health.storageNodesUp,
      partitions: health.partitions,
      partitionsQuorum: health.partitionsQuorum,
      partitionsAllOk: health.partitionsAllOk,
      nodesUp: nodes.filter((node) => node.isUp).length,
      buckets: buckets.length,
      layoutVersion,
    },
    health,
    nodes,
    buckets,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

function normalizeBucketInfo(raw) {
  return {
    id: String(raw?.id ?? ''),
    created: raw?.created ? String(raw.created) : null,
    globalAliases: Array.isArray(raw?.globalAliases) ? raw.globalAliases.map(String) : [],
    localAliases: Array.isArray(raw?.localAliases) ? raw.localAliases.map(String) : [],
    websiteAccess: raw?.websiteAccess === true,
    objects: typeof raw?.objects === 'number' ? raw.objects : null,
    bytes: typeof raw?.bytes === 'number' ? raw.bytes : null,
    unfinishedMultipartUploads: typeof raw?.unfinishedMultipartUploads === 'number' ? raw.unfinishedMultipartUploads : null,
    unfinishedMultipartUploadBytes: typeof raw?.unfinishedMultipartUploadBytes === 'number' ? raw.unfinishedMultipartUploadBytes : null,
  };
}

export default {
  async activate(ctx) {
    return {
      tools: {
        overview: async () => await overview(ctx),
        health: async () => ({ health: normalizeHealth(await getJson(ctx, '/v2/GetClusterHealth')) }),
        nodes: async () => ({ nodes: await getStatus(ctx) }),
        buckets: async () => ({ buckets: await listBuckets(ctx) }),
        bucket_info: async (args) => {
          const id = typeof args.id === 'string' ? args.id.trim() : '';
          const globalAlias = typeof args.globalAlias === 'string' ? args.globalAlias.trim() : '';
          if ((!id && !globalAlias) || (id && globalAlias)) {
            throw new Error('provide exactly one of id or globalAlias');
          }
          const raw = await getJson(ctx, '/v2/GetBucketInfo', id ? { id } : { globalAlias });
          return { bucket: normalizeBucketInfo(raw) };
        },
      },
      health: async () => {
        const raw = await getJson(ctx, '/v2/GetClusterHealth');
        const health = normalizeHealth(raw);
        const detail = `${health.connectedNodes}/${health.knownNodes} nodes connected, ${health.partitionsQuorum}/${health.partitions} partitions with quorum`;
        if (health.status === 'healthy') return { state: 'ok', detail };
        if (health.status === 'degraded') return { state: 'degraded', detail };
        return { state: 'down', detail };
      },
    };
  },
};
