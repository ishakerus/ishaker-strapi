'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const applyUsersPermissionsExtension = require('../src/extensions/users-permissions/strapi-server');

const makePlugin = (register) => ({
  contentTypes: { user: { schema: { attributes: { password: {} } } } },
  controllers: {
    auth: { register, callback: async () => undefined },
    user: { me: async () => undefined },
  },
});

test('direct Strapi registration cannot bind an arbitrary client id', async () => {
  let originalCalled = false;
  const plugin = applyUsersPermissionsExtension(
    makePlugin(async () => {
      originalCalled = true;
    }),
  );
  let rejection = '';
  const ctx = {
    state: { user: null },
    request: { body: { client: 99 } },
    unauthorized(message) {
      rejection = message;
      return { error: 'unauthorized' };
    },
  };

  await plugin.controllers.auth.register(ctx);

  assert.equal(originalCalled, false);
  assert.match(rejection, /iShaker portal/i);
});

test('the configured service account may initiate portal registration', async () => {
  const previousUsername = process.env.STRAPI_MACHINE_USER_USERNAME;
  process.env.STRAPI_MACHINE_USER_USERNAME = 'portal-service';
  let originalCalled = false;
  const plugin = applyUsersPermissionsExtension(
    makePlugin(async (ctx) => {
      originalCalled = true;
      ctx.response = { body: {} };
    }),
  );
  const ctx = {
    state: { user: { username: 'portal-service' } },
    request: { body: { client: 12, email: 'new@example.com' } },
    unauthorized() {
      throw new Error('service account was rejected');
    },
  };

  global.strapi = {
    entityService: {
      findOne: async () => ({ id: 12 }),
    },
  };

  try {
    await plugin.controllers.auth.register(ctx);
    assert.equal(originalCalled, true);
  } finally {
    if (previousUsername === undefined) {
      delete process.env.STRAPI_MACHINE_USER_USERNAME;
    } else {
      process.env.STRAPI_MACHINE_USER_USERNAME = previousUsername;
    }
    delete global.strapi;
  }
});
