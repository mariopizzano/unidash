import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasAnyPrivilege, hasPrivilege, type PermissionMap } from './permissions.js';

test('a privilege at root applies to descendants only when it propagates', () => {
  const propagated: PermissionMap = { '/': { 'VM.Backup': 1 } };
  assert.equal(hasPrivilege(propagated, '/vms/101', 'VM.Backup'), true);

  const notPropagated: PermissionMap = { '/': { 'VM.Backup': 0 } };
  assert.equal(hasPrivilege(notPropagated, '/vms/101', 'VM.Backup'), false);
});

test('a privilege at /vms applies to a guest only when it propagates', () => {
  const map: PermissionMap = {
    '/': { 'VM.Audit': 1 },
    '/vms': { 'VM.Backup': 1, 'VM.PowerMgmt': 0 },
  };
  assert.equal(hasPrivilege(map, '/vms/101', 'VM.Backup'), true);
  assert.equal(hasPrivilege(map, '/vms/101', 'VM.PowerMgmt'), false);
});

test('an exact grant applies regardless of propagate', () => {
  const map: PermissionMap = {
    '/vms/101': { 'VM.PowerMgmt': 1 },
  };
  assert.equal(hasPrivilege(map, '/vms/101', 'VM.PowerMgmt'), true);
  assert.equal(hasPrivilege(map, '/vms/102', 'VM.PowerMgmt'), false);
});

test('exact zero is not a grant', () => {
  const map: PermissionMap = {
    '/': { 'VM.Audit': 1 },
    '/vms/101': { 'VM.Backup': 0 },
  };
  assert.equal(hasPrivilege(map, '/vms/101', 'VM.Backup'), false);
});

test('hasAnyPrivilege finds grants on descendants', () => {
  const map: PermissionMap = {
    '/vms/101': { 'VM.PowerMgmt': 1 },
    '/vms/102': { 'VM.PowerMgmt': 1 },
  };
  assert.equal(hasAnyPrivilege(map, '/vms', 'VM.PowerMgmt'), true);
  assert.equal(hasAnyPrivilege(map, '/vms', 'VM.Backup'), false);
});

test('PBS datastore privilege is path-scoped', () => {
  const map: PermissionMap = {
    '/datastore/local': { 'Datastore.Verify': 1 },
  };
  assert.equal(hasPrivilege(map, '/datastore/local', 'Datastore.Verify'), true);
  assert.equal(hasPrivilege(map, '/datastore/other', 'Datastore.Verify'), false);
});
