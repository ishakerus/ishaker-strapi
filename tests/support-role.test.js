'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { isSupportAction, ensureSupportRole, createSupportUser } = require('../src/utils/support-role');
const fs = require('node:fs');
const path = require('node:path');

test('support can read every content API and only edit the requested content families', () => {
  const writable = ['machine', 'machine-cell', 'currency', 'preset', 'preset-cell', 'language', 'translation', 'translation-entry', 'translation-set', 'voice-clip', 'product', 'product-line', 'tutorial'];
  for (const api of fs.readdirSync(path.join(__dirname, '../src/api'))) {
    assert.equal(isSupportAction(`api::${api}`, api, 'find'), true, api);
    assert.equal(isSupportAction(`api::${api}`, api, 'findOne'), true, api);
    for (const action of ['create', 'update']) assert.equal(isSupportAction(`api::${api}`, api, action), writable.includes(api), `${api}.${action}`);
    assert.equal(isSupportAction(`api::${api}`, api, 'delete'), false, api);
  }
  for (const action of ['create', 'update', 'destroy', 'delete']) assert.equal(isSupportAction('plugin::users-permissions', 'user', action), false);
  assert.equal(isSupportAction('plugin::users-permissions', 'auth', 'register'), false);
  assert.equal(isSupportAction('plugin::users-permissions', 'role', 'updateRole'), false);
  assert.equal(isSupportAction('plugin::upload', 'content-api', 'destroy'), false);
  assert.equal(isSupportAction('api::machine', 'machine', 'putCellState'), false);
});

test('bootstrap removes excessive permissions and is repeatable', async () => {
  const permissions = {
    'api::machine': { controllers: { machine: { find: { enabled: false }, create: { enabled: false }, delete: { enabled: true } } } },
    'api::client': { controllers: { client: { update: { enabled: true } } } },
  };
  let creates = 0;
  const role = { id: 7, type: 'support' };
  const service = {
    createRole: async () => { creates++; },
    findOne: async () => ({ ...role, permissions }),
    updateRole: async (_id, data) => { assert.equal(data.permissions['api::client'].controllers.client.update.enabled, false); },
  };
  const strapi = { query: () => ({ findOne: async () => role }), plugin: () => ({ service: () => service }) };
  await ensureSupportRole(strapi);
  await ensureSupportRole(strapi);
  assert.equal(creates, 0);
  assert.equal(permissions['api::machine'].controllers.machine.delete.enabled, false);
  assert.equal(permissions['api::machine'].controllers.machine.create.enabled, true);
});

test('provisioning cannot reset or take over an existing account', async () => {
  const strapi = { query: () => ({ findOne: async () => ({ id: 5 }) }) };
  await assert.rejects(createSupportUser(strapi, { username: 'Artur', email: 'artur@example.invalid', password: 'a-strong-test-password' }), /already exists/);
});
