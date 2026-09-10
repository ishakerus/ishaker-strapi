'use strict';

/**
 * door-access service
 */

const { createCoreService } = require('@strapi/strapi').factories;

module.exports = createCoreService('api::door-access.door-access');
