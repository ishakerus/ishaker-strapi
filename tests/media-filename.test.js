'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  mediaKeyFromFilename,
  normalizeMediaFilename,
} = require('../src/utils/media-filename');

test('normalizes uploaded media filenames without changing their extension', () => {
  assert.equal(normalizeMediaFilename('Mango Peach copy.png'), 'mango-peach.png');
  assert.equal(normalizeMediaFilename('Snaq Fabriq-logo.png'), 'snaq-fabriq-logo.png');
  assert.equal(normalizeMediaFilename(' Some__Flavour   (1).WEBP '), 'some-flavour.webp');
  assert.equal(normalizeMediaFilename('---A@@@B---.jpg'), 'ab.jpg');
});

test('returns the exact key derived by the kiosk from the stored filename', () => {
  assert.equal(mediaKeyFromFilename('Some Flavour copy.png'), 'some-flavour');
});
