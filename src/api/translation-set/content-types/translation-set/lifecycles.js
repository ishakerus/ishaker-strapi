'use strict';

const { ApplicationError } = require('@strapi/utils').errors;

/**
 * Root packs are shared defaults: every client that has not overridden a key
 * reads through to them, so one bad content-API write would change the wording
 * on machines belonging to other clients.
 *
 * Editing them is still possible - from the Strapi admin panel, or from a seed
 * script running inside the container (no request context at all). What is
 * refused here is a write arriving over the content API as a portal/client
 * user, which is the only channel a client can reach.
 */
const isContentApiClientWrite = () => {
  const ctx = strapi.requestContext && strapi.requestContext.get();
  if (!ctx) return false;                       // seed script / bootstrap
  if (ctx.state && ctx.state.isAuthenticatedAdmin) return false;  // admin panel
  if (ctx.state && ctx.state.user) return true; // users-permissions caller
  return false;
};

const rootSetIds = async (where) => {
  const rows = await strapi.db.query('api::translation-set.translation-set').findMany({
    where,
    select: ['id', 'is_root'],
  });
  return rows.filter((r) => r.is_root).map((r) => r.id);
};

module.exports = {
  async beforeUpdate(event) {
    if (!isContentApiClientWrite()) return;
    const ids = await rootSetIds(event.params.where);
    if (ids.length) {
      throw new ApplicationError(
        `translation-set ${ids.join(', ')} is a root pack and is read-only over the API. ` +
        'Clone it (based_on) and edit the clone.'
      );
    }
  },

  async beforeDelete(event) {
    if (!isContentApiClientWrite()) return;
    const ids = await rootSetIds(event.params.where);
    if (ids.length) {
      throw new ApplicationError(`translation-set ${ids.join(', ')} is a root pack and cannot be deleted over the API.`);
    }
  },

  async beforeDeleteMany(event) {
    return module.exports.beforeDelete(event);
  },
};
