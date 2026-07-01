'use strict';

/**
 * company-data service
 */

const { createCoreService } = require('@strapi/strapi').factories;

module.exports = createCoreService('api::company-data.company-data');
