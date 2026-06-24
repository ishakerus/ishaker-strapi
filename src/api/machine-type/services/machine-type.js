'use strict';

/**
 * machine-type service
 */

const { createCoreService } = require('@strapi/strapi').factories;

module.exports = createCoreService('api::machine-type.machine-type');
