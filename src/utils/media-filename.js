'use strict';

const path = require('path');

const normalizeMediaFilename = (value) => {
  const filename = path.basename(String(value || '').trim()).toLowerCase();
  const extension = path.extname(filename);
  const rawStem = path.basename(filename, extension).trim();
  const withoutDuplicateSuffix = rawStem.replace(/(?: copy| \(\d+\))$/i, '');
  const stem = withoutDuplicateSuffix
    .trim()
    .replace(/[ _]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');

  return `${stem || 'media'}${extension}`;
};

const mediaKeyFromFilename = (value) => {
  const normalized = normalizeMediaFilename(value);
  return normalized.slice(0, normalized.length - path.extname(normalized).length);
};

module.exports = {
  mediaKeyFromFilename,
  normalizeMediaFilename,
};
