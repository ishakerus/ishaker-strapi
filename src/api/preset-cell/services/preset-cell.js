'use strict';

/**
 * preset-cell service
 */

const { createCoreService } = require('@strapi/strapi').factories;

module.exports = createCoreService('api::preset-cell.preset-cell');
