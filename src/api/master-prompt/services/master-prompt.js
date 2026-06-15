'use strict';

/**
 * master-prompt service
 */

const { createCoreService } = require('@strapi/strapi').factories;

module.exports = createCoreService('api::master-prompt.master-prompt');
