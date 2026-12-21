import {
  PLUGIN_API_VERSION,
  PLUGIN_CONFIG_KEY_PATTERN,
  PLUGIN_CONFIG_TYPES,
  PLUGIN_ID_PATTERN,
  PLUGIN_TOOL_PATTERN,
  PLUGIN_VERSION_PATTERN,
  PluginError,
  type PluginCompatibility,
  type PluginConfigField,
  type PluginConfigOption,
  type PluginConfigType,
  type PluginFileManifest,
  type PluginManifest,
  type PluginToolManifest,
  type PluginUiColumn,
  type PluginUiFormat,
  type PluginUiFormField,
  type PluginUiManifest,
  type PluginUiSource,
  type PluginUiStatItem,
  type PluginUiTab,
  type PluginUiWidget,
  type RegistryDocument,
  type RegistryEntry,
} from './types.js';

type Obj = Record<string, unknown>;

function fail(message: string): never {
  throw new PluginError(422, `invalid plugin manifest: ${message}`);
}

function isRecord(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown, field: string): Obj {
  if (!isRecord(value)) fail(`${field} must be an object`);
  return value;
}

function reqString(value: unknown, field: string, maxLength = 2000): string {
  if (typeof value !== 'string' || value.trim().length === 0) fail(`${field} must be a non-empty string`);
  const trimmed = value.trim();
  if (trimmed.length > maxLength) fail(`${field} must be at most ${maxLength} characters`);
  return trimmed;
}

function optString(value: unknown, field: string, maxLength = 2000): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') fail(`${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.length > maxLength) fail(`${field} must be at most ${maxLength} characters`);
  return trimmed;
}

function optBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') fail(`${field} must be a boolean`);
  return value;
}

function optNumber(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${field} must be a finite number`);
  return value;
}

function stringList(value: unknown, field: string, maxItems = 20): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) fail(`${field} must be an array`);
  if (value.length > maxItems) fail(`${field} must have at most ${maxItems} items`);
  return value.map((item, index) => reqString(item, `${field}[${index}]`, 60));
}

export function safeRelativePath(value: string, field: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200) {
    fail(`${field} must be a relative path (1..200 characters)`);
  }
  if (value.includes('\\') || value.includes(':') || value.startsWith('/')) {
    fail(`${field} must be a safe relative path`);
  }
  if (/[\u0000-\u001f]/.test(value)) fail(`${field} contains control characters`);
  const parts = value.split('/');
  if (parts.some((part) => part.length === 0 || part === '.' || part === '..')) {
    fail(`${field} must be a safe relative path`);
  }
  return value;
}

function parseCompatibility(value: unknown): PluginCompatibility {
  const raw = asRecord(value, 'compatibility');
  const pluginApi = raw.pluginApi;
  if (typeof pluginApi !== 'number' || !Number.isInteger(pluginApi)) {
    fail('compatibility.pluginApi must be an integer');
  }
  if (pluginApi !== PLUGIN_API_VERSION) {
    fail(`compatibility.pluginApi must be ${PLUGIN_API_VERSION} (got ${pluginApi})`);
  }
  const unidash = optString(raw.unidash, 'compatibility.unidash', 40);
  if (unidash !== undefined && !/^>=\s*\d+\.\d+\.\d+$/.test(unidash)) {
    fail('compatibility.unidash must look like ">=0.4.0"');
  }
  return { pluginApi, ...(unidash ? { unidash } : {}) };
}

function parseFiles(value: unknown, entry: string): PluginFileManifest[] {
  if (!Array.isArray(value) || value.length === 0) fail('files must be a non-empty array');
  if (value.length > 64) fail('files must have at most 64 entries');
  const files: PluginFileManifest[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < value.length; i += 1) {
    const raw = asRecord(value[i], `files[${i}]`);
    const path = safeRelativePath(reqString(raw.path, `files[${i}].path`, 200), `files[${i}].path`);
    if (seen.has(path)) fail(`files[${i}].path "${path}" is duplicated`);
    seen.add(path);
    const sha256 = reqString(raw.sha256, `files[${i}].sha256`, 64).toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sha256)) fail(`files[${i}].sha256 must be a 64-character hex digest`);
    files.push({ path, sha256 });
  }
  if (!seen.has(entry)) fail('entry must be listed in files');
  return files;
}

function parseConfigOptions(value: unknown, field: string): PluginConfigOption[] {
  if (!Array.isArray(value) || value.length === 0) fail(`${field} must be a non-empty array`);
  return value.map((item, index) => {
    const raw = asRecord(item, `${field}[${index}]`);
    return {
      label: reqString(raw.label, `${field}[${index}].label`, 80),
      value: reqString(raw.value, `${field}[${index}].value`, 200),
    };
  });
}

function parseConfigFields(value: unknown): PluginConfigField[] {
  if (!Array.isArray(value)) fail('config must be an array');
  if (value.length > 40) fail('config must have at most 40 fields');
  const fields: PluginConfigField[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < value.length; i += 1) {
    const raw = asRecord(value[i], `config[${i}]`);
    const key = reqString(raw.key, `config[${i}].key`, 40);
    if (!PLUGIN_CONFIG_KEY_PATTERN.test(key)) {
      fail(`config[${i}].key must match ${PLUGIN_CONFIG_KEY_PATTERN.source}`);
    }
    if (seen.has(key)) fail(`config[${i}].key "${key}" is duplicated`);
    seen.add(key);
    const type = reqString(raw.type, `config[${i}].type`, 20);
    if (!(PLUGIN_CONFIG_TYPES as readonly string[]).includes(type)) {
      fail(`config[${i}].type must be one of: ${PLUGIN_CONFIG_TYPES.join(', ')}`);
    }
    const options = raw.options !== undefined ? parseConfigOptions(raw.options, `config[${i}].options`) : undefined;
    if (type === 'select' && !options) fail(`config[${i}].options is required for select fields`);
    const env = optString(raw.env, `config[${i}].env`, 80);
    if (env !== undefined && !/^[A-Z][A-Z0-9_]*$/.test(env)) {
      fail(`config[${i}].env must be an uppercase environment variable name`);
    }
    const def = raw.default;
    if (def !== undefined) {
      if (type === 'number' && typeof def !== 'number') fail(`config[${i}].default must be a number`);
      if (type === 'boolean' && typeof def !== 'boolean') fail(`config[${i}].default must be a boolean`);
      if (['string', 'url', 'secret', 'select'].includes(type) && typeof def !== 'string') {
        fail(`config[${i}].default must be a string`);
      }
      if (type === 'url' && typeof def === 'string' && def.length > 0) {
        try {
          const u = new URL(def);
          if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol');
        } catch {
          fail(`config[${i}].default must be an http(s) URL`);
        }
      }
      if (type === 'select' && typeof def === 'string' && !options?.some((o) => o.value === def)) {
        fail(`config[${i}].default must be one of options`);
      }
    }
    fields.push({
      key,
      label: reqString(raw.label, `config[${i}].label`, 100),
      type: type as PluginConfigType,
      ...(raw.required === true ? { required: true } : {}),
      ...(def !== undefined ? { default: def as string | number | boolean } : {}),
      ...(optString(raw.help, `config[${i}].help`, 500) ? { help: optString(raw.help, `config[${i}].help`, 500) } : {}),
      ...(optString(raw.placeholder, `config[${i}].placeholder`, 200)
        ? { placeholder: optString(raw.placeholder, `config[${i}].placeholder`, 200) }
        : {}),
      ...(options ? { options } : {}),
      ...(env ? { env } : {}),
    });
  }
  return fields;
}

function parseTools(value: unknown): PluginToolManifest[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail('tools must be an array');
  if (value.length > 64) fail('tools must have at most 64 entries');
  const tools: PluginToolManifest[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < value.length; i += 1) {
    const raw = asRecord(value[i], `tools[${i}]`);
    const name = reqString(raw.name, `tools[${i}].name`, 40);
    if (!PLUGIN_TOOL_PATTERN.test(name)) {
      fail(`tools[${i}].name must match ${PLUGIN_TOOL_PATTERN.source}`);
    }
    if (seen.has(name)) fail(`tools[${i}].name "${name}" is duplicated`);
    seen.add(name);
    const inputSchema = raw.inputSchema === undefined ? { type: 'object', properties: {} } : raw.inputSchema;
    if (!isRecord(inputSchema)) fail(`tools[${i}].inputSchema must be a JSON schema object`);
    if (inputSchema.type !== 'object') fail(`tools[${i}].inputSchema.type must be "object"`);
    const timeoutMs = optNumber(raw.timeoutMs, `tools[${i}].timeoutMs`);
    if (timeoutMs !== undefined && (timeoutMs < 1000 || timeoutMs > 120_000)) {
      fail(`tools[${i}].timeoutMs must be between 1000 and 120000`);
    }
    tools.push({
      name,
      title: optString(raw.title, `tools[${i}].title`, 100) ?? name,
      description: reqString(raw.description, `tools[${i}].description`, 1200),
      inputSchema,
      ...(raw.write === true ? { write: true } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    });
  }
  return tools;
}

const UI_FORMATS: readonly PluginUiFormat[] = [
  'text',
  'number',
  'bytes',
  'percent',
  'datetime',
  'duration',
  'code',
  'badge',
];
const UI_TONES: readonly string[] = ['ok', 'warn', 'danger', 'idle'];

function optFormat(value: unknown, field: string, allowBadge = true): PluginUiFormat | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !(UI_FORMATS as readonly string[]).includes(value)) {
    fail(`${field} must be one of: ${UI_FORMATS.join(', ')}`);
  }
  if (!allowBadge && value === 'badge') fail(`${field} cannot be "badge"`);
  return value as PluginUiFormat;
}

function parseToneMap(value: unknown, field: string): Record<string, string> | undefined {
  if (value === undefined || value === null) return undefined;
  const raw = asRecord(value, field);
  const out: Record<string, string> = {};
  for (const [key, tone] of Object.entries(raw)) {
    if (typeof tone !== 'string' || !UI_TONES.includes(tone)) {
      fail(`${field}.${key} must be one of: ${UI_TONES.join(', ')}`);
    }
    out[key] = tone;
  }
  return out;
}

function parseUi(value: unknown, toolNames: Set<string>): PluginUiManifest {
  const raw = asRecord(value, 'ui');
  if (raw.tabs === undefined) return {};
  if (!Array.isArray(raw.tabs)) fail('ui.tabs must be an array');
  if (raw.tabs.length > 20) fail('ui.tabs must have at most 20 entries');
  const tabs: PluginUiTab[] = [];
  const seenTabs = new Set<string>();
  for (let ti = 0; ti < raw.tabs.length; ti += 1) {
    const tabRaw = asRecord(raw.tabs[ti], `ui.tabs[${ti}]`);
    const id = reqString(tabRaw.id, `ui.tabs[${ti}].id`, 40);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) fail(`ui.tabs[${ti}].id must be lowercase kebab-case`);
    if (seenTabs.has(id)) fail(`ui.tabs[${ti}].id "${id}" is duplicated`);
    seenTabs.add(id);

    const sources: PluginUiSource[] = [];
    const sourceIds = new Set<string>();
    if (tabRaw.sources !== undefined) {
      if (!Array.isArray(tabRaw.sources)) fail(`ui.tabs[${ti}].sources must be an array`);
      for (let si = 0; si < tabRaw.sources.length; si += 1) {
        const s = asRecord(tabRaw.sources[si], `ui.tabs[${ti}].sources[${si}]`);
        const sid = reqString(s.id, `ui.tabs[${ti}].sources[${si}].id`, 40);
        if (!/^[a-z][a-z0-9_-]*$/.test(sid)) fail(`ui.tabs[${ti}].sources[${si}].id must be lowercase`);
        if (sourceIds.has(sid)) fail(`ui.tabs[${ti}].sources[${si}].id "${sid}" is duplicated`);
        sourceIds.add(sid);
        const tool = reqString(s.tool, `ui.tabs[${ti}].sources[${si}].tool`, 40);
        if (!toolNames.has(tool)) fail(`ui.tabs[${ti}].sources[${si}].tool references unknown tool "${tool}"`);
        const args = s.args === undefined ? undefined : asRecord(s.args, `ui.tabs[${ti}].sources[${si}].args`);
        sources.push({ id: sid, tool, ...(args ? { args } : {}) });
      }
    }

    if (!Array.isArray(tabRaw.widgets)) fail(`ui.tabs[${ti}].widgets must be an array`);
    if (tabRaw.widgets.length > 40) fail(`ui.tabs[${ti}].widgets must have at most 40 entries`);
    const widgets: PluginUiWidget[] = [];
    for (let wi = 0; wi < tabRaw.widgets.length; wi += 1) {
      const wField = `ui.tabs[${ti}].widgets[${wi}]`;
      const w = asRecord(tabRaw.widgets[wi], wField);
      const type = reqString(w.type, `${wField}.type`, 20);
      const title = optString(w.title, `${wField}.title`, 120);
      if (type === 'stats') {
        const defaultSource = optString(w.source, `${wField}.source`, 40);
        if (defaultSource && !sourceIds.has(defaultSource)) fail(`${wField}.source references unknown source "${defaultSource}"`);
        if (!Array.isArray(w.items) || w.items.length === 0) fail(`${wField}.items must be a non-empty array`);
        if (w.items.length > 30) fail(`${wField}.items must have at most 30 entries`);
        const items: PluginUiStatItem[] = w.items.map((item, ii) => {
          const it = asRecord(item, `${wField}.items[${ii}]`);
          const source = optString(it.source, `${wField}.items[${ii}].source`, 40) ?? defaultSource ?? (sources.length === 1 ? sources[0]!.id : undefined);
          if (!source || !sourceIds.has(source)) fail(`${wField}.items[${ii}] needs a valid source`);
          const format = optFormat(it.format, `${wField}.items[${ii}].format`, false) as Exclude<PluginUiFormat, 'badge'> | undefined;
          let tone: string | undefined;
          if (it.tone !== undefined) {
            if (typeof it.tone !== 'string' || !UI_TONES.includes(it.tone)) fail(`${wField}.items[${ii}].tone is invalid`);
            tone = it.tone;
          }
          return {
            label: reqString(it.label, `${wField}.items[${ii}].label`, 80),
            path: reqString(it.path, `${wField}.items[${ii}].path`, 200),
            source,
            ...(format ? { format } : {}),
            ...(tone ? { tone: tone as PluginUiStatItem['tone'] } : {}),
            ...(it.toneMap !== undefined ? { toneMap: parseToneMap(it.toneMap, `${wField}.items[${ii}].toneMap`)! } : {}),
          };
        });
        widgets.push({ type: 'stats', ...(title ? { title } : {}), ...(defaultSource ? { source: defaultSource } : {}), items });
        continue;
      }
      if (type === 'table') {
        const source = reqString(w.source, `${wField}.source`, 40);
        if (!sourceIds.has(source)) fail(`${wField}.source references unknown source "${source}"`);
        if (!Array.isArray(w.columns) || w.columns.length === 0) fail(`${wField}.columns must be a non-empty array`);
        if (w.columns.length > 20) fail(`${wField}.columns must have at most 20 entries`);
        const columns: PluginUiColumn[] = w.columns.map((col, ci) => {
          const c = asRecord(col, `${wField}.columns[${ci}]`);
          const format = optFormat(c.format, `${wField}.columns[${ci}].format`);
          return {
            key: reqString(c.key, `${wField}.columns[${ci}].key`, 80),
            label: reqString(c.label, `${wField}.columns[${ci}].label`, 80),
            ...(format ? { format } : {}),
            ...(c.toneMap !== undefined ? { toneMap: parseToneMap(c.toneMap, `${wField}.columns[${ci}].toneMap`)! } : {}),
          };
        });
        widgets.push({
          type: 'table',
          ...(title ? { title } : {}),
          source,
          ...(optString(w.path, `${wField}.path`, 200) ? { path: optString(w.path, `${wField}.path`, 200) } : {}),
          columns,
        });
        continue;
      }
      if (type === 'form') {
        const tool = reqString(w.tool, `${wField}.tool`, 40);
        if (!toolNames.has(tool)) fail(`${wField}.tool references unknown tool "${tool}"`);
        if (!Array.isArray(w.fields)) fail(`${wField}.fields must be an array`);
        if (w.fields.length > 30) fail(`${wField}.fields must have at most 30 entries`);
        const fields: PluginUiFormField[] = w.fields.map((field, fi) => {
          const f = asRecord(field, `${wField}.fields[${fi}]`);
          const ftype = reqString(f.type, `${wField}.fields[${fi}].type`, 20);
          if (!['string', 'password', 'number', 'boolean', 'select'].includes(ftype)) {
            fail(`${wField}.fields[${fi}].type must be string, password, number, boolean or select`);
          }
          const options = f.options !== undefined ? parseConfigOptions(f.options, `${wField}.fields[${fi}].options`) : undefined;
          if (ftype === 'select' && !options) fail(`${wField}.fields[${fi}].options is required for select fields`);
          return {
            key: reqString(f.key, `${wField}.fields[${fi}].key`, 60),
            label: reqString(f.label, `${wField}.fields[${fi}].label`, 100),
            type: ftype as PluginUiFormField['type'],
            ...(f.required === true ? { required: true } : {}),
            ...(optString(f.placeholder, `${wField}.fields[${fi}].placeholder`, 160)
              ? { placeholder: optString(f.placeholder, `${wField}.fields[${fi}].placeholder`, 160) }
              : {}),
            ...(optString(f.help, `${wField}.fields[${fi}].help`, 400)
              ? { help: optString(f.help, `${wField}.fields[${fi}].help`, 400) }
              : {}),
            ...(options ? { options } : {}),
            ...(f.default !== undefined &&
            (typeof f.default === 'string' || typeof f.default === 'number' || typeof f.default === 'boolean')
              ? { default: f.default }
              : {}),
          };
        });
        widgets.push({
          type: 'form',
          title: title ?? reqString(w.title, `${wField}.title`, 120),
          ...(optString(w.description, `${wField}.description`, 600)
            ? { description: optString(w.description, `${wField}.description`, 600) }
            : {}),
          tool,
          ...(optString(w.submitLabel, `${wField}.submitLabel`, 80) ? { submitLabel: optString(w.submitLabel, `${wField}.submitLabel`, 80) } : {}),
          ...(optString(w.confirm, `${wField}.confirm`, 400) ? { confirm: optString(w.confirm, `${wField}.confirm`, 400) } : {}),
          fields,
        });
        continue;
      }
      if (type === 'text') {
        widgets.push({
          type: 'text',
          ...(title ? { title } : {}),
          content: reqString(w.content, `${wField}.content`, 4000),
        });
        continue;
      }
      if (type === 'json') {
        const source = optString(w.source, `${wField}.source`, 40);
        if (source && !sourceIds.has(source)) fail(`${wField}.source references unknown source "${source}"`);
        widgets.push({
          type: 'json',
          ...(title ? { title } : {}),
          ...(source ? { source } : {}),
          ...(optString(w.path, `${wField}.path`, 200) ? { path: optString(w.path, `${wField}.path`, 200) } : {}),
        });
        continue;
      }
      fail(`${wField}.type "${type}" is not supported`);
    }

    tabs.push({
      id,
      title: reqString(tabRaw.title, `ui.tabs[${ti}].title`, 100),
      ...(optString(tabRaw.description, `ui.tabs[${ti}].description`, 600)
        ? { description: optString(tabRaw.description, `ui.tabs[${ti}].description`, 600) }
        : {}),
      ...(sources.length > 0 ? { sources } : {}),
      widgets,
    });
  }
  return { tabs };
}

/** Validate and normalize untrusted plugin manifest JSON. */
export function parsePluginManifest(value: unknown): PluginManifest {
  const raw = asRecord(value, 'manifest');
  if (raw.schemaVersion !== 1) fail('schemaVersion must be 1');
  const id = reqString(raw.id, 'id', 60);
  if (!PLUGIN_ID_PATTERN.test(id)) fail(`id must match ${PLUGIN_ID_PATTERN.source}`);
  const version = reqString(raw.version, 'version', 40);
  if (!PLUGIN_VERSION_PATTERN.test(version)) fail('version must be semver (for example 1.0.0)');
  const entry = safeRelativePath(reqString(raw.entry, 'entry', 200), 'entry');
  if (!entry.endsWith('.mjs') && !entry.endsWith('.js')) fail('entry must be a .mjs or .js file');
  const files = parseFiles(raw.files, entry);
  const tools = parseTools(raw.tools);
  const toolNames = new Set(tools.map((tool) => tool.name));
  const ui = raw.ui !== undefined ? parseUi(raw.ui, toolNames) : {};
  const homepage = optString(raw.homepage, 'homepage', 500);
  if (homepage !== undefined) {
    try {
      const u = new URL(homepage);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol');
    } catch {
      fail('homepage must be an http(s) URL');
    }
  }
  const manifest: PluginManifest = {
    schemaVersion: 1,
    id,
    name: reqString(raw.name, 'name', 80),
    version,
    description: reqString(raw.description, 'description', 600),
    author: reqString(raw.author, 'author', 100),
    ...(optString(raw.license, 'license', 60) ? { license: optString(raw.license, 'license', 60) } : {}),
    ...(homepage ? { homepage } : {}),
    ...(optString(raw.icon, 'icon', 200) ? { icon: optString(raw.icon, 'icon', 200) } : {}),
    ...(stringList(raw.categories, 'categories') ? { categories: stringList(raw.categories, 'categories') } : {}),
    ...(stringList(raw.keywords, 'keywords', 30) ? { keywords: stringList(raw.keywords, 'keywords', 30) } : {}),
    compatibility: parseCompatibility(raw.compatibility),
    entry,
    files,
    ...(raw.config !== undefined ? { config: parseConfigFields(raw.config) } : {}),
    ...(tools.length > 0 ? { tools } : {}),
    ...(ui.tabs && ui.tabs.length > 0 ? { ui } : {}),
  };
  return manifest;
}

function parseVersion(value: string): [number, number, number] {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(value);
  if (!match) return [0, 0, 0];
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function versionAtLeast(current: string, minimum: string): boolean {
  const a = parseVersion(current);
  const b = parseVersion(minimum);
  if (a[0] !== b[0]) return a[0] > b[0];
  if (a[1] !== b[1]) return a[1] > b[1];
  return a[2] >= b[2];
}

/** Check pluginApi and optional minimum unidash version. */
export function assertPluginCompatible(manifest: PluginManifest, unidashVersion: string): void {
  if (manifest.compatibility.pluginApi !== PLUGIN_API_VERSION) {
    throw new PluginError(422, `plugin requires API ${manifest.compatibility.pluginApi}, this unidash supports ${PLUGIN_API_VERSION}`);
  }
  const range = manifest.compatibility.unidash;
  if (range) {
    const minimum = range.replace(/^>=\s*/, '');
    if (!versionAtLeast(unidashVersion, minimum)) {
      throw new PluginError(422, `plugin requires unidash ${range}, running ${unidashVersion}`);
    }
  }
}

export function parseRegistryDocument(value: unknown): RegistryDocument {
  if (!isRecord(value)) throw new PluginError(502, 'invalid plugin registry: expected a JSON object');
  if (value.schemaVersion !== 1) throw new PluginError(502, 'invalid plugin registry: schemaVersion must be 1');
  if (!Array.isArray(value.plugins)) throw new PluginError(502, 'invalid plugin registry: plugins must be an array');
  if (value.plugins.length > 500) throw new PluginError(502, 'invalid plugin registry: too many plugins');
  const seen = new Set<string>();
  const plugins: RegistryEntry[] = [];
  for (let i = 0; i < value.plugins.length; i += 1) {
    const raw = value.plugins[i];
    if (!isRecord(raw)) throw new PluginError(502, `invalid plugin registry: plugins[${i}] must be an object`);
    const field = `invalid plugin registry: plugins[${i}]`;
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!PLUGIN_ID_PATTERN.test(id)) throw new PluginError(502, `${field}.id is invalid`);
    if (seen.has(id)) throw new PluginError(502, `${field}.id "${id}" is duplicated`);
    seen.add(id);
    const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id;
    const version = typeof raw.version === 'string' ? raw.version.trim() : '';
    if (!PLUGIN_VERSION_PATTERN.test(version)) throw new PluginError(502, `${field}.version is invalid`);
    const description = typeof raw.description === 'string' ? raw.description.trim() : '';
    if (!description) throw new PluginError(502, `${field}.description is required`);
    const author = typeof raw.author === 'string' && raw.author.trim() ? raw.author.trim() : 'Unknown';
    const manifestUrl = typeof raw.manifestUrl === 'string' ? raw.manifestUrl.trim() : '';
    if (!manifestUrl) throw new PluginError(502, `${field}.manifestUrl is required`);
    let categories: string[] | undefined;
    if (raw.categories !== undefined) {
      if (!Array.isArray(raw.categories) || raw.categories.some((c) => typeof c !== 'string')) {
        throw new PluginError(502, `${field}.categories must be an array of strings`);
      }
      categories = raw.categories.slice(0, 10).map((c) => (c as string).trim()).filter(Boolean);
    }
    plugins.push({
      id,
      name,
      version,
      description,
      author,
      ...(categories && categories.length > 0 ? { categories } : {}),
      manifestUrl,
    });
  }
  const updatedAt = typeof value.updatedAt === 'string' ? value.updatedAt : undefined;
  return { schemaVersion: 1, ...(updatedAt ? { updatedAt } : {}), plugins };
}

function validateValue(schema: Obj, value: unknown, path: string): void {
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    throw new PluginError(400, `invalid arguments: ${path} must be one of: ${schema.enum.map(String).join(', ')}`);
  }
  const expected = schema.type;
  if (typeof expected === 'string') {
    if (expected === 'object') {
      if (!isRecord(value)) throw new PluginError(400, `invalid arguments: ${path} must be an object`);
      const properties = isRecord(schema.properties) ? schema.properties : {};
      const required = Array.isArray(schema.required) ? schema.required : [];
      for (const key of required) {
        if (typeof key === 'string' && value[key] === undefined) {
          throw new PluginError(400, `invalid arguments: ${path}.${key} is required`);
        }
      }
      for (const [key, item] of Object.entries(value)) {
        const propSchema = properties[key];
        if (propSchema === undefined) {
          if (schema.additionalProperties === false) {
            throw new PluginError(400, `invalid arguments: ${path}.${key} is not allowed`);
          }
          continue;
        }
        if (isRecord(propSchema)) validateValue(propSchema, item, path ? `${path}.${key}` : key);
      }
      return;
    }
    if (expected === 'array') {
      if (!Array.isArray(value)) throw new PluginError(400, `invalid arguments: ${path} must be an array`);
      if (isRecord(schema.items)) value.forEach((item, i) => validateValue(schema.items as Obj, item, `${path}[${i}]`));
      return;
    }
    if (expected === 'string') {
      if (typeof value !== 'string') throw new PluginError(400, `invalid arguments: ${path} must be a string`);
      if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
        throw new PluginError(400, `invalid arguments: ${path} is too short`);
      }
      if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
        throw new PluginError(400, `invalid arguments: ${path} is too long`);
      }
      if (typeof schema.pattern === 'string') {
        let pattern: RegExp;
        try {
          pattern = new RegExp(schema.pattern);
        } catch {
          throw new PluginError(500, `invalid tool schema pattern for ${path}`);
        }
        if (!pattern.test(value)) {
          throw new PluginError(400, `invalid arguments: ${path} does not match ${schema.pattern}`);
        }
      }
      return;
    }
    if (expected === 'integer' || expected === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new PluginError(400, `invalid arguments: ${path} must be a number`);
      }
      if (expected === 'integer' && !Number.isInteger(value)) {
        throw new PluginError(400, `invalid arguments: ${path} must be an integer`);
      }
      if (typeof schema.minimum === 'number' && value < schema.minimum) {
        throw new PluginError(400, `invalid arguments: ${path} must be at least ${schema.minimum}`);
      }
      if (typeof schema.maximum === 'number' && value > schema.maximum) {
        throw new PluginError(400, `invalid arguments: ${path} must be at most ${schema.maximum}`);
      }
      return;
    }
    if (expected === 'boolean') {
      if (typeof value !== 'boolean') throw new PluginError(400, `invalid arguments: ${path} must be a boolean`);
      return;
    }
    if (expected === 'null') {
      if (value !== null) throw new PluginError(400, `invalid arguments: ${path} must be null`);
      return;
    }
  }
}

/** Validate tool arguments against the JSON Schema subset documented in docs/PLUGINS.md. */
export function validateToolArguments(schema: Record<string, unknown>, args: Record<string, unknown>): void {
  validateValue(schema, args, '');
}
