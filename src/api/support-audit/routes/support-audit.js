'use strict';
module.exports = require('@strapi/strapi').factories.createCoreRouter('api::support-audit.support-audit', { only: ['find', 'findOne'] });
