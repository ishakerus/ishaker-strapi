'use strict';

const utils = require('@strapi/utils');

module.exports = (plugin) => {
  const passwordAttribute = plugin.contentTypes.user.schema?.attributes?.password;

  if (passwordAttribute) {
    delete passwordAttribute.minLength;
  }

  const { ApplicationError } = utils.errors;
  const originalRegister = plugin.controllers.auth.register;
  const originalCallback = plugin.controllers.auth.callback;

  const syncClientPortalAccess = async ({ clientId, email, provider }) => {
    if (!clientId || !email) return;

    await strapi.entityService.update('api::client.client', clientId, {
      data: {
        portal_email: email.toLowerCase(),
        portal_access_enabled: true,
        portal_auth_provider: provider || 'local',
      },
    });
  };

  const attachClientToUserByEmail = async (user, provider) => {
    if (!user?.id || user.client || !user.email) return user;

    const client = await strapi.query('api::client.client').findOne({
      where: {
        portal_email: user.email.toLowerCase(),
        portal_access_enabled: true,
      },
    });

    if (!client?.id) {
      throw new ApplicationError('No client account is configured for this email address.');
    }

    await strapi.entityService.update('plugin::users-permissions.user', user.id, {
      data: {
        client: client.id,
      },
    });

    await syncClientPortalAccess({
      clientId: client.id,
      email: user.email,
      provider,
    });

    return strapi.entityService.findOne('plugin::users-permissions.user', user.id, {
      populate: ['client'],
    });
  };

  plugin.controllers.auth.register = async (ctx) => {
    const clientId = ctx.request.body?.client;
    const email = typeof ctx.request.body?.email === 'string' ? ctx.request.body.email : '';

    if (!clientId) {
      throw new ApplicationError('A linked client is required for portal registration.');
    }

    const client = await strapi.entityService.findOne('api::client.client', clientId);
    if (!client) {
      throw new ApplicationError('The linked client could not be found.');
    }

    await originalRegister(ctx);

    const userId = ctx.response?.body?.user?.id;
    if (!userId) return;

    await strapi.entityService.update('plugin::users-permissions.user', userId, {
      data: {
        client: clientId,
      },
    });

    await syncClientPortalAccess({
      clientId,
      email,
      provider: 'local',
    });
  };

  plugin.controllers.auth.callback = async (ctx) => {
    await originalCallback(ctx);

    const provider = ctx.params.provider || 'local';
    if (provider === 'local') return;

    const user = ctx.response?.body?.user;
    if (!user?.id) return;

    await attachClientToUserByEmail(user, provider);
  };

  return plugin;
};
