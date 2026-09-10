'use strict';

/**
 * splash controller
 */

const { createCoreController } = require('@strapi/strapi').factories;

const serviceUsername = () => process.env.STRAPI_MACHINE_USER_USERNAME || '';
const serviceEmail = () => (process.env.STRAPI_MACHINE_USER_LOGIN || '').toLowerCase();

const isServiceUser = (user) =>
  Boolean(
    user &&
      ((serviceUsername() && user.username === serviceUsername()) ||
        (serviceEmail() && String(user.email || '').toLowerCase() === serviceEmail()))
  );

const canRead = (user, splash) =>
  splash?.author?.username === 'root' ||
  (user?.id && String(splash?.author?.id) === String(user.id));

module.exports = createCoreController('api::splash.splash', ({ strapi }) => ({
  async find(ctx) {
    const user = ctx.state.user;
    if (!isServiceUser(user)) {
      const ownership = user?.id
        ? {
            $or: [
              { author: { username: { $eq: 'root' } } },
              { author: { id: { $eq: user.id } } },
            ],
          }
        : { author: { username: { $eq: 'root' } } };
      ctx.query.filters = ctx.query.filters
        ? { $and: [ctx.query.filters, ownership] }
        : ownership;
    }
    return super.find(ctx);
  },

  async findOne(ctx) {
    const user = ctx.state.user;
    if (!isServiceUser(user)) {
      const splash = await strapi.entityService.findOne(
        'api::splash.splash',
        ctx.params.id,
        { populate: { author: { fields: ['id', 'username'] } } },
      );
      if (!splash || !canRead(user, splash)) return ctx.notFound();
    }
    return super.findOne(ctx);
  },

  async update(ctx) {
    const user = ctx.state.user;
    if (!isServiceUser(user)) {
      const splash = await strapi.entityService.findOne(
        'api::splash.splash',
        ctx.params.id,
        { populate: { author: { fields: ['id', 'username'] } } },
      );
      if (!splash || String(splash.author?.id) !== String(user?.id)) {
        return ctx.forbidden('Only the owner can update this splash.');
      }
      ctx.request.body.data = {
        ...(ctx.request.body.data || {}),
        author: user.id,
      };
    }
    return super.update(ctx);
  },
}));
