'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const extendUpload = require('../src/extensions/upload/strapi-server');

const buildService = (related = []) => {
  const calls = [];
  const plugin = {
    services: {
      upload: () => ({
        async formatFileInfo(file, fileInfo) {
          calls.push({ type: 'format', file, fileInfo });
          return { name: fileInfo.name };
        },
        async updateFileInfo(id, fileInfo) {
          calls.push({ type: 'update', id, fileInfo });
          return fileInfo;
        },
        async replace() {
          calls.push({ type: 'replace' });
        },
        async findOne() {
          return { id: 1, name: 'mango-peach.png' };
        },
      }),
    },
  };
  extendUpload(plugin);
  const strapi = {
    db: {
      query: () => ({
        findOne: async () => ({
          id: 1,
          name: 'mango-peach.png',
          related,
        }),
      }),
    },
  };

  return { calls, service: plugin.services.upload({ strapi }) };
};

test('normalizes an image name before Strapi persists it', async () => {
  const { calls, service } = buildService();
  await service.formatFileInfo(
    { filename: 'Some Flavour copy.png', type: 'image/png' },
    {},
  );

  assert.equal(calls[0].file.filename, 'some-flavour.png');
  assert.equal(calls[0].fileInfo.name, 'some-flavour.png');
});

test('refuses to rename media linked to a kiosk-key record', async () => {
  const { service } = buildService([{ __type: 'api::taste.taste', id: 9 }]);

  await assert.rejects(
    service.updateFileInfo(1, { name: 'new-key.png' }),
    /machine media key/i,
  );
});

test('still allows metadata edits and unreferenced media renames', async () => {
  const linked = buildService([{ __type: 'api::brand.brand', id: 4 }]);
  await linked.service.updateFileInfo(1, {
    name: 'mango-peach.png',
    caption: 'Updated caption',
  });

  const unlinked = buildService();
  await unlinked.service.updateFileInfo(1, { name: 'new-key.png' });
  assert.equal(unlinked.calls.at(-1).type, 'update');
});
