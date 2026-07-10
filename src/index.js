const ROLE_ACTIONS_BY_API = {
  machine: ['find', 'findOne', 'create', 'update'],
  client: ['find', 'findOne'],
};

const ensureGoogleProviderConfig = async (strapi) => {
  const key = process.env.GOOGLE_CLIENT_ID;
  const secret = process.env.GOOGLE_CLIENT_SECRET;

  if (!key || !secret) {
    strapi.log.warn('Google auth bootstrap skipped because GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET is missing.');
    return;
  }

  const pluginStore = strapi.store({ type: 'plugin', name: 'users-permissions' });
  const grantConfig = (await pluginStore.get({ key: 'grant' })) || {};
  const googleConfig = grantConfig.google || {};

  const nextConfig = {
    ...grantConfig,
    google: {
      ...googleConfig,
      enabled: true,
      key,
      secret,
      scope: ['email', 'profile'],
    },
  };

  await pluginStore.set({ key: 'grant', value: nextConfig });
};

const ensureApiPermissions = async (strapi, role) => {
  const roleService = strapi.plugin('users-permissions').service('role');
  const fullRole = await roleService.findOne(role.id);

  let changed = false;

  for (const [apiName, actions] of Object.entries(ROLE_ACTIONS_BY_API)) {
    const permissions = fullRole.permissions[`api::${apiName}`]?.controllers?.[apiName];

    if (!permissions) {
      strapi.log.warn(`${apiName} permissions could not be located for the authenticated role.`);
      continue;
    }

    for (const action of actions) {
      if (permissions[action] && !permissions[action].enabled) {
        permissions[action].enabled = true;
        changed = true;
      }
    }
  }

  if (!changed) {
    return;
  }

  await roleService.updateRole(role.id, {
    name: fullRole.name,
    description: fullRole.description,
    permissions: fullRole.permissions,
  });
};

const ensureLocalMachineUser = async (strapi, role) => {
  const login = process.env.STRAPI_MACHINE_USER_LOGIN;
  const password = process.env.STRAPI_MACHINE_USER_PASSWORD;
  const username = process.env.STRAPI_MACHINE_USER_USERNAME || login;

  if (!login || !password) {
    strapi.log.warn(
      'Skipping local machine user bootstrap because STRAPI_MACHINE_USER_LOGIN or STRAPI_MACHINE_USER_PASSWORD is missing.'
    );
    return;
  }

  const email = login.toLowerCase();
  const existingUser = await strapi.query('plugin::users-permissions.user').findOne({
    where: {
      $or: [{ email }, { username }],
    },
  });

  const userPayload = {
    username,
    email,
    password,
    provider: 'local',
    confirmed: true,
    blocked: false,
    role: role.id,
  };

  if (existingUser) {
    await strapi.entityService.update('plugin::users-permissions.user', existingUser.id, {
      data: userPayload,
    });
    return;
  }

  await strapi.entityService.create('plugin::users-permissions.user', {
    data: userPayload,
  });
};

module.exports = {
  register(/*{ strapi }*/) {},
  async bootstrap({ strapi }) {
    const authenticatedRole = await strapi
      .query('plugin::users-permissions.role')
      .findOne({ where: { type: 'authenticated' } });

    if (!authenticatedRole) {
      strapi.log.warn('Authenticated role not found; skipping machine user bootstrap.');
      return;
    }

    await ensureApiPermissions(strapi, authenticatedRole);
    await ensureLocalMachineUser(strapi, authenticatedRole);
    await ensureGoogleProviderConfig(strapi);
  },
};
