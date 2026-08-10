'use strict';

/**
 * circle service
 */

const { createCoreService } = require('@strapi/strapi').factories;

module.exports = createCoreService('api::circle.circle');
