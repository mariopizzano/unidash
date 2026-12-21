import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NpmError, NpmService } from './npm.js';
import { AuditLog } from './audit.js';
import { createLogger } from './logger.js';

interface Recorded {
  method: string;
  path: string;
  authorization?: string;
  body?: unknown;
}

async function startNpm(): Promise<{
  url: string;
  requests: Recorded[];
  close: () => Promise<void>;
}> {
  const requests: Recorded[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8');
      let body: unknown;
      try {
        body = bodyText ? JSON.parse(bodyText) : undefined;
      } catch {
        body = bodyText;
      }
      requests.push({
        method: req.method ?? '',
        path: req.url ?? '',
        authorization: req.headers.authorization,
        body,
      });
      const path = req.url ?? '';
      const send = (status: number, payload: unknown): void => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      };
      if (path === '/api/nginx/proxy-hosts' && req.method === 'GET') {
        send(200, [{ id: 1, domain_names: ['a.example'] }]);
        return;
      }
      if (path === '/api/nginx/proxy-hosts' && req.method === 'POST') {
        send(201, { id: 2, ...(body as object) });
        return;
      }
      if (path === '/api/nginx/proxy-hosts/2' && req.method === 'PUT') {
        send(200, { id: 2, ...(body as object) });
        return;
      }
      if (path === '/api/nginx/proxy-hosts/2' && req.method === 'DELETE') {
        send(200, true);
        return;
      }
      if (path === '/api/nginx/certificates/5/renew' && req.method === 'POST') {
        send(200, { renewed: true });
        return;
      }
      if (path === '/api/nginx/streams') {
        if (req.method === 'GET') {
          send(401, { error: { message: 'unauthorized' } });
          return;
        }
        if (req.method === 'POST') {
          send(201, { id: 4, enabled: true, ...(body as object) });
          return;
        }
      }
      if (path === '/api/nginx/streams/4/disable' && req.method === 'POST') {
        send(200, true);
        return;
      }
      if (path === '/api/nginx/redirection-hosts' && req.method === 'POST') {
        send(201, { id: 9, enabled: true, ...(body as object) });
        return;
      }
      if (path === '/api/nginx/redirection-hosts/9/disable' && req.method === 'POST') {
        send(200, true);
        return;
      }
      if (path.startsWith('/api/nginx/access-lists') && req.method === 'GET') {
        send(200, []);
        return;
      }
      if (path === '/api/nginx/certificates/validate' && req.method === 'POST') {
        send(200, { certificate: { cn: 'custom.example' } });
        return;
      }
      if (path === '/api/nginx/certificates' && req.method === 'POST') {
        send(201, { id: 11, ...(typeof body === 'object' && body !== null ? body : {}) });
        return;
      }
      if (path === '/api/nginx/certificates/11/upload' && req.method === 'POST') {
        send(200, { certificate: true });
        return;
      }
      send(404, { error: { message: 'not found' } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

test('NPM list sends bearer token and returns resource arrays', async () => {
  const npm = await startNpm();
  const svc = new NpmService(
    { url: npm.url, token: 'secret-token', insecureTls: false },
    false,
    undefined,
    createLogger('error'),
  );
  try {
    const items = await svc.list('proxy-hosts');
    assert.equal(Array.isArray(items), true);
    assert.equal(items.length, 1);
    assert.equal(npm.requests[0]?.path, '/api/nginx/proxy-hosts');
    assert.equal(npm.requests[0]?.authorization, 'Bearer secret-token');
    assert.equal(svc.status().configured, true);
    assert.equal(svc.status().writeEnabled, false);

    await assert.rejects(() => svc.list('unknown-kind'), (e: unknown) => {
      assert.ok(e instanceof NpmError);
      assert.equal(e.status, 404);
      return true;
    });
    await assert.rejects(() => svc.get('proxy-hosts', 'abc'), (e: unknown) => {
      assert.ok(e instanceof NpmError);
      assert.equal(e.status, 400);
      return true;
    });
  } finally {
    await npm.close();
  }
});

test('NPM create, update, delete and renew require write flag and are audited', async () => {
  const npm = await startNpm();
  const dir = mkdtempSync(join(tmpdir(), 'unidash-npm-'));
  try {
    const audit = new AuditLog(dir);
    const readOnly = new NpmService(
      { url: npm.url, token: 'secret-token', insecureTls: false },
      false,
      audit,
    );
    await assert.rejects(() => readOnly.create('proxy-hosts', { domain_names: ['b.example'] }), (e: unknown) => {
      assert.ok(e instanceof NpmError);
      assert.equal(e.status, 403);
      return true;
    });
    assert.equal(npm.requests.length, 0);

    const svc = new NpmService(
      { url: npm.url, token: 'secret-token', insecureTls: false },
      true,
      audit,
    );
    const created = await svc.create('proxy-hosts', { domain_names: ['b.example'], forward_port: 8080 });
    assert.deepEqual(created, { id: 2, domain_names: ['b.example'], forward_port: 8080 });
    assert.equal(npm.requests[0]?.method, 'POST');
    assert.deepEqual(npm.requests[0]?.body, { domain_names: ['b.example'], forward_port: 8080 });

    const updated = await svc.update('proxy-hosts', '2', { forward_port: 9090 });
    assert.deepEqual(updated, { id: 2, forward_port: 9090 });
    assert.equal(npm.requests[1]?.method, 'PUT');
    assert.equal(npm.requests[1]?.path, '/api/nginx/proxy-hosts/2');

    const removed = await svc.remove('proxy-hosts', '2');
    assert.equal(removed, true);
    assert.equal(npm.requests[2]?.method, 'DELETE');
    assert.equal(npm.requests[2]?.path, '/api/nginx/proxy-hosts/2');

    const renewed = await svc.renewCertificate('5');
    assert.deepEqual(renewed, { renewed: true });
    assert.equal(npm.requests[3]?.method, 'POST');
    assert.equal(npm.requests[3]?.path, '/api/nginx/certificates/5/renew');

    await assert.rejects(() => svc.create('proxy-hosts', []), (e: unknown) => {
      assert.ok(e instanceof NpmError);
      assert.equal(e.status, 400);
      return true;
    });

    const events = await audit.tail(20);
    const actions = events.map((e) => e.action);
    assert.ok(actions.includes('npm.create'));
    assert.ok(actions.includes('npm.update'));
    assert.ok(actions.includes('npm.delete'));
    assert.ok(actions.includes('npm.renew'));
  } finally {
    await npm.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('NPM access lists expand relations and host enabled state uses enable/disable endpoints', async () => {
  const npm = await startNpm();
  const svc = new NpmService({ url: npm.url, token: 'secret-token', insecureTls: false }, true);
  try {
    await svc.list('access-lists');
    assert.equal(npm.requests.at(-1)?.path, '/api/nginx/access-lists?expand=items,clients');
    await svc.get('access-lists', '7');
    assert.equal(npm.requests.at(-1)?.path, '/api/nginx/access-lists/7?expand=items,clients');

    const redirect = await svc.create('redirection-hosts', {
      domain_names: ['old.example'],
      forward_scheme: 'https',
      forward_http_code: 301,
      forward_domain_name: 'new.example',
      enabled: false,
    });
    assert.deepEqual(redirect, {
      id: 9,
      enabled: false,
      domain_names: ['old.example'],
      forward_scheme: 'https',
      forward_http_code: 301,
      forward_domain_name: 'new.example',
    });
    const redirectPost = npm.requests.find(
      (r) => r.method === 'POST' && r.path === '/api/nginx/redirection-hosts',
    );
    assert.equal(redirectPost?.body && 'enabled' in (redirectPost.body as object), false);
    assert.ok(
      npm.requests.some(
        (r) => r.method === 'POST' && r.path === '/api/nginx/redirection-hosts/9/disable',
      ),
    );

    const stream = await svc.create('streams', {
      incoming_port: 12345,
      forwarding_host: '192.168.1.10',
      forwarding_port: 80,
      tcp_forwarding: true,
      udp_forwarding: false,
      enabled: false,
      ssl_preread: true,
      meta: {},
    });
    assert.deepEqual(stream, {
      id: 4,
      enabled: false,
      incoming_port: 12345,
      forwarding_host: '192.168.1.10',
      forwarding_port: 80,
      tcp_forwarding: true,
      udp_forwarding: false,
      meta: { ssl_preread: true },
    });
    assert.ok(
      npm.requests.some((r) => r.method === 'POST' && r.path === '/api/nginx/streams/4/disable'),
    );
  } finally {
    await npm.close();
  }
});

test('NPM custom certificates validate, create and upload as multipart form data', async () => {
  const npm = await startNpm();
  const svc = new NpmService({ url: npm.url, token: 'secret-token', insecureTls: false }, true);
  try {
    const created = await svc.create('certificates', {
      provider: 'other',
      nice_name: 'My Cert',
      certificate: '-----BEGIN CERTIFICATE-----\nCERT\n-----END CERTIFICATE-----',
      certificate_key: '-----BEGIN PRIVATE KEY-----\nKEY\n-----END PRIVATE KEY-----',
      intermediate_certificate: '',
    });
    assert.deepEqual(created, { id: 11, provider: 'other', nice_name: 'My Cert' });
    const paths = npm.requests.map((r) => `${r.method} ${r.path}`);
    assert.deepEqual(paths, [
      'POST /api/nginx/certificates/validate',
      'POST /api/nginx/certificates',
      'POST /api/nginx/certificates/11/upload',
    ]);
    const validateBody = npm.requests[0]?.body;
    assert.equal(typeof validateBody, 'string');
    assert.match(String(validateBody), /name="certificate"/);
    assert.match(String(validateBody), /name="certificate_key"/);
    assert.doesNotMatch(String(validateBody), /name="intermediate_certificate"/);
    const createBody = npm.requests[1]?.body;
    assert.deepEqual(createBody, { provider: 'other', nice_name: 'My Cert' });
  } finally {
    await npm.close();
  }
});

test('NPM upstream errors are mapped and missing configuration is reported', async () => {
  const npm = await startNpm();
  try {
    const svc = new NpmService({ url: npm.url, token: 'secret-token', insecureTls: false }, true);
    await assert.rejects(() => svc.list('streams'), (e: unknown) => {
      assert.ok(e instanceof NpmError);
      assert.equal(e.status, 401);
      assert.match(e.message, /unauthorized/);
      return true;
    });
    const missing = new NpmService(undefined, false);
    assert.equal(missing.status().configured, false);
    await assert.rejects(() => missing.list('proxy-hosts'), (e: unknown) => {
      assert.ok(e instanceof NpmError);
      assert.equal(e.status, 503);
      return true;
    });
  } finally {
    await npm.close();
  }
});
