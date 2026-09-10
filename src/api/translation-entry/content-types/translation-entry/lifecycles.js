'use strict';

const { ApplicationError } = require('@strapi/utils').errors;

/**
 * Same rule as translation-set/lifecycles.js, one level down: an entry that
 * belongs to a root pack must not be rewritten over the content API, or a
 * client could edit the shared defaults key by key instead of the pack itself.
 */
const isContentApiClientWrite = () => {
  const ctx = strapi.requestContext && strapi.requestContext.get();
  if (!ctx) return false;
  if (ctx.state && ctx.state.isAuthenticatedAdmin) return false;
  if (ctx.state && ctx.state.user) return true;
  return false;
};

const belongsToRootPack = async (where) => {
  const rows = await strapi.db.query('api::translation-entry.translation-entry').findMany({
    where,
    select: ['id'],
    populate: { translation_set: { select: ['id', 'is_root'] } },
  });
  return rows
    .filter((r) => r.translation_set && r.translation_set.is_root)
    .map((r) => r.id);
};

const refuse = async (event) => {
  if (!isContentApiClientWrite()) return;
  const ids = await belongsToRootPack(event.params.where);
  if (ids.length) {
    throw new ApplicationError(
      `translation-entry ${ids.join(', ')} belongs to a root pack and is read-only over the API.`
    );
  }
};

module.exports = {
  beforeUpdate: refuse,
  beforeDelete: refuse,
  beforeDeleteMany: refuse,

  // create is guarded too: writing a NEW entry into a root pack is the same
  // escalation as editing an existing one.
  async beforeCreate(event) {
    if (!isContentApiClientWrite()) return;
    const setId = event.params.data && event.params.data.translation_set;
    const id = setId && (setId.id || setId.connect?.[0]?.id || setId);
    if (!id) return;
    const set = await strapi.db.query('api::translation-set.translation-set').findOne({
      where: { id },
      select: ['id', 'is_root'],
    });
    if (set && set.is_root) {
      throw new ApplicationError(`translation-set ${id} is a root pack; entries cannot be added to it over the API.`);
    }
  },
};
