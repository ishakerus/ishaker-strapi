'use strict';

const serviceUsername = () => process.env.STRAPI_MACHINE_USER_USERNAME || '';
const serviceEmail = () => (process.env.STRAPI_MACHINE_USER_LOGIN || '').toLowerCase();

const isServiceUser = (user) =>
  Boolean(
    user &&
      ((serviceUsername() && user.username === serviceUsername()) ||
        (serviceEmail() && String(user.email || '').toLowerCase() === serviceEmail()))
  );

const rootUserId = async () => {
  const root = await strapi.query('plugin::users-permissions.user').findOne({
    where: { username: 'root' },
    select: ['id'],
  });
  return root?.id || null;
};

module.exports = {
  async beforeCreate(event) {
    const ctx = strapi.requestContext && strapi.requestContext.get();
    const user = ctx?.state?.isAuthenticatedAdmin ? null : ctx?.state?.user;

    // A direct client content-API write always belongs to that client. The
    // trusted service account may explicitly stamp the portal user's ID.
    if (user && !isServiceUser(user)) {
      event.params.data.author = user.id;
      return;
    }
    if (event.params.data.author) return;

    const rootId = await rootUserId();
    if (!rootId) {
      throw new Error('Cannot create a splash because the root user is missing.');
    }
    event.params.data.author = rootId;
  },
};
