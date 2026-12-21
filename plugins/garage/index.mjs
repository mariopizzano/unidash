function baseUrl(config) {
  return String(config.url ?? '').replace(/\/+$/, '');
}

function headers(ctx) {
  return { Authorization: `Bearer ${ctx.config.adminToken}`, Accept: 'application/json' };
}

async function call(ctx, method, path, options = {}) {
  const res = await ctx.http.raw({
    url: `${baseUrl(ctx.config)}${path}`,
    method,
    headers: headers(ctx),
    ...(options.query ? { query: options.query } : {}),
    ...(options.body !== undefined ? { json: options.body } : {}),
    timeoutMs: options.timeoutMs ?? 15_000,
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Garage HTTP ${res.status} for ${path}: ${res.body.slice(0, 300)}`);
  }
  if (!res.body.trim()) return null;
  try {
    return JSON.parse(res.body);
  } catch {
    return res.body;
  }
}

async function getJson(ctx, path, query) {
  return call(ctx, 'GET', path, { ...(query ? { query } : {}), timeoutMs: 10_000 });
}

function numberOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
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

function normalizeQuotas(quotas) {
  return {
    maxSize: numberOrNull(quotas?.maxSize),
    maxObjects: numberOrNull(quotas?.maxObjects),
  };
}

function normalizeBucketInfo(raw) {
  const websiteConfig = raw?.websiteConfig && typeof raw.websiteConfig === 'object' ? raw.websiteConfig : null;
  return {
    id: String(raw?.id ?? ''),
    created: raw?.created ? String(raw.created) : null,
    globalAliases: Array.isArray(raw?.globalAliases) ? raw.globalAliases.map(String) : [],
    websiteAccess: raw?.websiteAccess === true,
    websiteConfig: websiteConfig
      ? {
          indexDocument: websiteConfig.indexDocument ? String(websiteConfig.indexDocument) : null,
          errorDocument: websiteConfig.errorDocument ? String(websiteConfig.errorDocument) : null,
        }
      : null,
    objects: numberOrNull(raw?.objects),
    bytes: numberOrNull(raw?.bytes),
    unfinishedMultipartUploads: numberOrNull(raw?.unfinishedMultipartUploads),
    unfinishedMultipartUploadBytes: numberOrNull(raw?.unfinishedMultipartUploadBytes),
    quotas: normalizeQuotas(raw?.quotas),
    keys: Array.isArray(raw?.keys)
      ? raw.keys.map((key) => ({
          accessKeyId: String(key?.accessKeyId ?? ''),
          name: String(key?.name ?? ''),
          permissions: {
            read: key?.permissions?.read === true,
            write: key?.permissions?.write === true,
            owner: key?.permissions?.owner === true,
          },
          localAliases: Array.isArray(key?.bucketLocalAliases) ? key.bucketLocalAliases.map(String) : [],
        }))
      : [],
  };
}

function normalizeKey(item, includeSecret = false) {
  const out = {
    accessKeyId: String(item?.accessKeyId ?? item?.id ?? ''),
    name: String(item?.name ?? ''),
    expired: item?.expired === true,
    created: item?.created ? String(item.created) : null,
    expiration: item?.expiration ? String(item.expiration) : null,
  };
  if (item?.permissions) {
    out.permissions = { createBucket: item.permissions.createBucket === true };
  }
  if (Array.isArray(item?.buckets)) {
    out.buckets = item.buckets.map((b) => ({
      id: String(b?.id ?? ''),
      globalAliases: Array.isArray(b?.globalAliases) ? b.globalAliases.map(String) : [],
      localAliases: Array.isArray(b?.localAliases) ? b.localAliases.map(String) : [],
      permissions: {
        read: b?.permissions?.read === true,
        write: b?.permissions?.write === true,
        owner: b?.permissions?.owner === true,
      },
    }));
  }
  if (includeSecret) out.secretAccessKey = item?.secretAccessKey ?? null;
  return out;
}

async function getStatus(ctx) {
  return normalizeNodes(await getJson(ctx, '/v2/GetClusterStatus'));
}

async function listBuckets(ctx) {
  const raw = await getJson(ctx, '/v2/ListBuckets', { limit: 1000 });
  return Array.isArray(raw) ? raw.map(normalizeBucket) : [];
}

async function listKeys(ctx) {
  const raw = await getJson(ctx, '/v2/ListKeys', { limit: 1000 });
  const keys = Array.isArray(raw) ? raw.map((item) => normalizeKey({ ...item, accessKeyId: item?.id ?? item?.accessKeyId })) : [];
  return { total: keys.length, keys };
}

async function resolveBucketId(ctx, value) {
  const bucket = String(value ?? '').trim();
  if (!bucket) throw new Error('bucket id or global alias is required');
  if (/^[0-9a-fA-F]{64}$/.test(bucket)) return bucket.toLowerCase();
  const info = await getJson(ctx, '/v2/GetBucketInfo', { globalAlias: bucket });
  if (!info?.id) throw new Error(`Garage bucket not found: ${bucket}`);
  return String(info.id);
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
  const buckets =
    bucketsResult.status === 'fulfilled' && Array.isArray(bucketsResult.value)
      ? bucketsResult.value.map(normalizeBucket)
      : [];
  const layoutVersion =
    statusResult.status === 'fulfilled'
      ? Number(pick(statusResult.value, 'layoutVersion', 'layout_version') ?? 0)
      : null;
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

export default {
  async activate(ctx) {
    return {
      tools: {
        overview: async () => await overview(ctx),
        health: async () => ({ health: normalizeHealth(await getJson(ctx, '/v2/GetClusterHealth')) }),
        nodes: async () => ({ nodes: await getStatus(ctx) }),
        buckets: async () => ({ buckets: await listBuckets(ctx) }),
        keys: async () => await listKeys(ctx),
        bucket_info: async (args) => {
          const id = typeof args.id === 'string' ? args.id.trim() : '';
          const globalAlias = typeof args.globalAlias === 'string' ? args.globalAlias.trim() : '';
          if ((!id && !globalAlias) || (id && globalAlias)) {
            throw new Error('provide exactly one of id or globalAlias');
          }
          const raw = await getJson(ctx, '/v2/GetBucketInfo', id ? { id } : { globalAlias });
          return { bucket: normalizeBucketInfo(raw) };
        },
        key_info: async (args) => {
          const accessKeyId = String(args.accessKeyId ?? '').trim();
          if (!accessKeyId) throw new Error('accessKeyId is required');
          const raw = await getJson(ctx, '/v2/GetKeyInfo', { id: accessKeyId });
          return { key: normalizeKey(raw) };
        },
        create_bucket: async (args) => {
          const globalAlias = typeof args.globalAlias === 'string' ? args.globalAlias.trim() : '';
          const body = globalAlias ? { globalAlias } : {};
          const raw = await call(ctx, 'POST', '/v2/CreateBucket', { body });
          return { bucket: normalizeBucketInfo(raw) };
        },
        delete_bucket: async (args) => {
          const id = await resolveBucketId(ctx, args.bucket);
          await call(ctx, 'POST', '/v2/DeleteBucket', { query: { id } });
          return { ok: true, id, deleted: true };
        },
        create_key: async (args) => {
          const name = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : 'unidash-key';
          const raw = await call(ctx, 'POST', '/v2/CreateKey', { body: { name } });
          return { key: normalizeKey(raw, true) };
        },
        delete_key: async (args) => {
          const accessKeyId = String(args.accessKeyId ?? '').trim();
          if (!accessKeyId) throw new Error('accessKeyId is required');
          await call(ctx, 'POST', '/v2/DeleteKey', { query: { id: accessKeyId } });
          return { ok: true, accessKeyId, deleted: true };
        },
        update_bucket_website: async (args) => {
          const id = await resolveBucketId(ctx, args.bucket);
          const enabled = args.enabled === true;
          const websiteAccess = { enabled };
          if (typeof args.indexDocument === 'string' && args.indexDocument.trim()) {
            websiteAccess.indexDocument = args.indexDocument.trim();
          }
          if (typeof args.errorDocument === 'string' && args.errorDocument.trim()) {
            websiteAccess.errorDocument = args.errorDocument.trim();
          }
          const raw = await call(ctx, 'POST', '/v2/UpdateBucket', {
            query: { id },
            body: { websiteAccess },
          });
          return { bucket: normalizeBucketInfo(raw) };
        },
        update_bucket_quota: async (args) => {
          const hasSize = typeof args.maxSizeBytes === 'number';
          const hasObjects = typeof args.maxObjects === 'number';
          if (!hasSize && !hasObjects) throw new Error('at least one of maxSizeBytes or maxObjects is required');
          const id = await resolveBucketId(ctx, args.bucket);
          const current = await getJson(ctx, '/v2/GetBucketInfo', { id });
          const quotas = normalizeQuotas(current?.quotas);
          const next = {
            maxSize: hasSize ? args.maxSizeBytes : (quotas.maxSize ?? null),
            maxObjects: hasObjects ? args.maxObjects : (quotas.maxObjects ?? null),
          };
          const raw = await call(ctx, 'POST', '/v2/UpdateBucket', {
            query: { id },
            body: { quotas: next },
          });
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
