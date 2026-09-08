'use strict';
const { createCoreController } = require('@strapi/strapi').factories;

module.exports = createCoreController('api::support-audit.support-audit', ({ strapi }) => ({
  async record(ctx) {
    const user = ctx.state.user;
    if (!user || user.role?.type !== 'support' || user.blocked) return ctx.forbidden();
    const input = ctx.request.body || {};
    if (!['login', 'cabinet_start', 'cabinet_end', 'write_attempt', 'write_result'].includes(input.event)) {
      return ctx.badRequest('Invalid audit event');
    }
    const data = {
      event: input.event, support_user_id: user.id, support_username: user.username,
    };
    for (const key of ['target_user_id', 'client_id', 'machine_id', 'status']) {
      if (Number.isSafeInteger(input[key]) && input[key] > 0) data[key] = input[key];
    }
    for (const key of ['session_id', 'path', 'method']) {
      if (typeof input[key] === 'string') data[key] = input[key].slice(0, 250);
    }
    await strapi.entityService.create('api::support-audit.support-audit', { data });
    ctx.body = { ok: true };
  },
}));
