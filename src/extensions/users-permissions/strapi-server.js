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
  const originalMe = plugin.controllers.user.me;

  const findPortalRole = () =>
    strapi.query('plugin::users-permissions.role').findOne({
      where: { type: 'portal_client' },
    });

  const isMachineServiceUser = (user) => {
    const username = process.env.STRAPI_MACHINE_USER_USERNAME || '';
    const email = String(process.env.STRAPI_MACHINE_USER_LOGIN || '').toLowerCase();
    return Boolean(
      user &&
        ((username && user.username === username) ||
          (email && String(user.email || '').toLowerCase() === email))
    );
  };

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

    const portalRole = await findPortalRole();
    if (!portalRole?.id) {
      throw new ApplicationError('The Portal Client role is not configured.');
    }

    await strapi.entityService.update('plugin::users-permissions.user', user.id, {
      data: {
        client: client.id,
        role: portalRole.id,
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
    // Portal registration creates and binds a Client before creating its user.
    // Accepting a browser-supplied client id here would let anyone register
    // directly against Strapi and take over another client's machines. Only the
    // frontend BFF's authenticated service account may perform this bind.
    if (!isMachineServiceUser(ctx.state.user)) {
      return ctx.unauthorized('Portal registration must be completed through the iShaker portal.');
    }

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

    const portalRole = await findPortalRole();
    if (!portalRole?.id) {
      throw new ApplicationError('The Portal Client role is not configured.');
    }

    await strapi.entityService.update('plugin::users-permissions.user', userId, {
      data: {
        client: clientId,
        role: portalRole.id,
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

  plugin.controllers.user.me = async (ctx) => {
    await originalMe(ctx);

    const userId = ctx.state.user?.id;
    if (!userId || !ctx.body) return;

    const user = await strapi.entityService.findOne(
      'plugin::users-permissions.user',
      userId,
      { populate: ['role', 'client'] }
    );

    ctx.body.role = user?.role
      ? {
          id: user.role.id,
          name: user.role.name,
          type: user.role.type,
        }
      : null;
    ctx.body.client = user?.client
      ? {
          id: user.client.id,
          company: user.client.company,
        }
      : null;
  };

  return plugin;
};
