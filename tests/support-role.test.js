'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { isSupportAction, ensureSupportRole, createSupportUser } = require('../src/utils/support-role');
const fs = require('node:fs');
const path = require('node:path');

test('support can perform every content API action, deletion included', () => {
  for (const api of fs.readdirSync(path.join(__dirname, '../src/api'))) {
    for (const action of ['find', 'findOne', 'create', 'update', 'delete']) {
      assert.equal(isSupportAction(`api::${api}`, api, action), true, `${api}.${action}`);
    }
  }
  for (const action of ['putCellState', 'putFreeMode', 'setFreeMode', 'applyPreset']) {
    assert.equal(isSupportAction('api::machine', 'machine', action), true, `machine.${action}`);
  }
  assert.equal(isSupportAction('plugin::upload', 'content-api', 'upload'), true);
  assert.equal(isSupportAction('plugin::upload', 'content-api', 'destroy'), true);
});

test('account administration stays out of reach', () => {
  for (const action of ['create', 'update', 'destroy', 'delete']) {
    assert.equal(isSupportAction('plugin::users-permissions', 'user', action), false, `user.${action}`);
  }
  assert.equal(isSupportAction('plugin::users-permissions', 'user', 'me'), true);
  assert.equal(isSupportAction('plugin::users-permissions', 'auth', 'register'), false);
  assert.equal(isSupportAction('plugin::users-permissions', 'role', 'updateRole'), false);
  assert.equal(isSupportAction('plugin::users-permissions', 'role', 'find'), true);
});

test('bootstrap grants content deletion, revokes account administration and is repeatable', async () => {
  const permissions = {
    'api::machine': { controllers: { machine: { find: { enabled: false }, create: { enabled: false }, delete: { enabled: false } } } },
    'api::product-line': { controllers: { 'product-line': { delete: { enabled: false } } } },
    'plugin::users-permissions': { controllers: { user: { create: { enabled: true }, me: { enabled: false } } } },
  };
  let creates = 0;
  const role = { id: 7, type: 'support' };
  const service = {
    createRole: async () => { creates++; },
    findOne: async () => ({ ...role, permissions }),
    updateRole: async (_id, data) => {
      assert.equal(data.permissions['api::machine'].controllers.machine.delete.enabled, true);
      assert.equal(data.permissions['api::product-line'].controllers['product-line'].delete.enabled, true);
    },
  };
  const strapi = { query: () => ({ findOne: async () => role }), plugin: () => ({ service: () => service }) };
  await ensureSupportRole(strapi);
  await ensureSupportRole(strapi);
  assert.equal(creates, 0);
  assert.equal(permissions['api::machine'].controllers.machine.find.enabled, true);
  assert.equal(permissions['plugin::users-permissions'].controllers.user.create.enabled, false);
  assert.equal(permissions['plugin::users-permissions'].controllers.user.me.enabled, true);
});

test('provisioning cannot reset or take over an existing account', async () => {
  const strapi = { query: () => ({ findOne: async () => ({ id: 5 }) }) };
  await assert.rejects(createSupportUser(strapi, { username: 'Artur', email: 'artur@example.invalid', password: 'a-strong-test-password' }), /already exists/);
});
