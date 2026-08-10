'use strict';

/**
 * voice-clip service
 */

const { createCoreService } = require('@strapi/strapi').factories;

module.exports = createCoreService('api::voice-clip.voice-clip');
