const ROLE_ACTIONS_BY_API = {
  machine: ['find', 'findOne', 'create', 'update', 'setFreeMode'],
  'machine-cell': ['find', 'findOne', 'create', 'update', 'delete'],
  client: ['find', 'findOne', 'update'],
  'product-line': ['find', 'findOne', 'create', 'update', 'delete'],
  product: ['find', 'findOne', 'create', 'update', 'delete'],
  cup: ['find', 'findOne'],
  brand: ['find', 'findOne'],
  splash: ['find', 'findOne'],
  circle: ['find', 'findOne', 'create', 'update', 'delete'],
  taste: ['find', 'findOne', 'create', 'update', 'delete'],
  currency: ['find', 'findOne', 'create', 'update', 'delete'],
  language: ['find', 'findOne', 'create', 'update', 'delete'],
  'machine-type': ['find', 'findOne'],
  preset: ['find', 'findOne', 'create', 'update', 'delete'],
  'preset-cell': ['find', 'findOne', 'create', 'update', 'delete'],
  translation: ['find', 'findOne', 'create', 'update', 'delete'],
  'translation-entry': ['find', 'findOne', 'create', 'update', 'delete'],
  'translation-set': ['find', 'findOne', 'create', 'update', 'delete'],
  'voice-clip': ['find', 'findOne', 'create', 'update', 'delete'],
  sale: ['find', 'findOne', 'summary'],
  // Written once an hour by fleetstats.py (called from fleetsales_cron.sh) and read
  // back by whoever renders the fleet dashboard. `update` is what the collector needs;
  // the single type holds one `stats` JSON and nothing else.
  statistic: ['find', 'update'],
  'door-access': ['find', 'findOne', 'create'],
};

const PUBLIC_ROLE_ACTIONS_BY_API = {
  // Read-only, and only `find`: the single type holds one pre-masked `stats` JSON built
  // by fleetstats.py for the public site. Serial numbers are masked at build time and
  // no nickname, client, address or tailscale IP ever enters it, so nothing here
  // identifies a unit. `update` stays with the authenticated role — the collector is
  // the only writer.
  statistic: ['find'],
  taste: ['find', 'findOne'],
  splash: ['find', 'findOne'],
  circle: ['find', 'findOne'],
  currency: ['find', 'findOne'],
  language: ['find', 'findOne'],
  preset: ['find', 'findOne'],
  'preset-cell': ['find', 'findOne'],
  translation: ['find', 'findOne'],
  'translation-entry': ['find', 'findOne'],
  'translation-set': ['find', 'findOne'],
  'voice-clip': ['find', 'findOne'],
};

const PORTAL_ROLE_TYPE = 'portal_client';
const PORTAL_ROLE_NAME = 'Portal Client';
const CLIENT_ROLE_TYPE = 'client';
const CLIENT_ROLE_NAME = 'Client';
const normalizeRoleKey = (value) =>
  String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');

const isProductClientRole = (role) =>
  normalizeRoleKey(role?.type) === 'productclient' ||
  normalizeRoleKey(role?.name) === 'productclient';

const isClientRole = (role) =>
  normalizeRoleKey(role?.type) === 'client' ||
  normalizeRoleKey(role?.name) === 'client';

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

const ensureDefaultCurrency = async (strapi) => {
  const existing = await strapi
    .query('api::currency.currency')
    .findOne({ where: { code: 'USD' } });
  if (existing) return existing;

  const currency = await strapi.entityService.create('api::currency.currency', {
    data: {
      code: 'USD',
      name: 'US Dollar',
      symbol: '$',
      symbol_position: 'before',
      decimal_digits: 2,
      thousands_separator: ',',
      decimal_separator: '.',
      isActive: true,
    },
  });
  strapi.log.info('Created default USD currency.');
  return currency;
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

  const userPermissions =
    fullRole.permissions['plugin::users-permissions']?.controllers?.user;

  for (const action of ['find', 'findOne']) {
    if (userPermissions?.[action] && !userPermissions[action].enabled) {
      userPermissions[action].enabled = true;
      changed = true;
    }
  }

  // The registration route is public by default, so Strapi evaluates an
  // authenticated request against the caller's role instead of the public
  // role. The portal BFF deliberately calls this route with the machine
  // service user's JWT; allow that request to reach the controller, where the
  // service identity and linked client are validated before registration.
  const authPermissions =
    fullRole.permissions['plugin::users-permissions']?.controllers?.auth;
  if (authPermissions?.register && !authPermissions.register.enabled) {
    authPermissions.register.enabled = true;
    changed = true;
  }

  const uploadPermissions =
    fullRole.permissions['plugin::upload']?.controllers?.['content-api'];
  for (const action of ['find', 'findOne', 'upload']) {
    if (uploadPermissions?.[action] && !uploadPermissions[action].enabled) {
      uploadPermissions[action].enabled = true;
      changed = true;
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

const ensurePublicApiPermissions = async (strapi, role) => {
  const roleService = strapi.plugin('users-permissions').service('role');
  const fullRole = await roleService.findOne(role.id);
  let changed = false;

  for (const [apiName, actions] of Object.entries(PUBLIC_ROLE_ACTIONS_BY_API)) {
    const permissions = fullRole.permissions[`api::${apiName}`]?.controllers?.[apiName];

    for (const action of actions) {
      if (permissions?.[action] && !permissions[action].enabled) {
        permissions[action].enabled = true;
        changed = true;
      }
    }
  }

  if (changed) {
    await roleService.updateRole(role.id, {
      name: fullRole.name,
      description: fullRole.description,
      permissions: fullRole.permissions,
    });
  }
};

const disableAllPermissions = (permissions) => {
  for (const type of Object.values(permissions)) {
    for (const controller of Object.values(type.controllers || {})) {
      for (const action of Object.values(controller)) {
        action.enabled = false;
        action.policy = '';
      }
    }
  }
};

const ensurePortalClientRole = async (strapi) => {
  const roleService = strapi.plugin('users-permissions').service('role');
  let role = await strapi
    .query('plugin::users-permissions.role')
    .findOne({ where: { type: PORTAL_ROLE_TYPE } });

  if (!role) {
    await roleService.createRole({
      name: PORTAL_ROLE_NAME,
      description: 'Client portal users. Can only resolve their own authenticated profile.',
      type: PORTAL_ROLE_TYPE,
      permissions: {
        'plugin::users-permissions': {
          controllers: {
            user: {
              me: { enabled: true, policy: '' },
            },
          },
        },
      },
    });

    role = await strapi
      .query('plugin::users-permissions.role')
      .findOne({ where: { type: PORTAL_ROLE_TYPE } });
  }

  const fullRole = await roleService.findOne(role.id);
  disableAllPermissions(fullRole.permissions);

  const mePermission =
    fullRole.permissions['plugin::users-permissions']?.controllers?.user?.me;

  if (!mePermission) {
    throw new Error('users-permissions.user.me permission is unavailable.');
  }

  mePermission.enabled = true;

  await roleService.updateRole(role.id, {
    name: PORTAL_ROLE_NAME,
    description: 'Client portal users. Can only resolve their own authenticated profile.',
    permissions: fullRole.permissions,
  });

  return role;
};

const enableProfileOnlyPermissions = (permissions) => {
  disableAllPermissions(permissions);

  for (const [typeName, type] of Object.entries(permissions)) {
    for (const [controllerName, controller] of Object.entries(type.controllers || {})) {
      for (const [actionName, action] of Object.entries(controller)) {
        if (
          typeName === 'plugin::users-permissions' &&
          controllerName === 'user' &&
          actionName === 'me'
        ) {
          action.enabled = true;
        }

        if (
          typeName === 'plugin::users-permissions' &&
          controllerName === 'auth' &&
          [
            'changePassword',
            'resetPassword',
            'forgotPassword',
            'emailConfirmation',
            'sendEmailConfirmation',
          ].includes(actionName)
        ) {
          action.enabled = true;
        }
      }
    }
  }
};

const ensureClientRole = async (strapi) => {
  const roleService = strapi.plugin('users-permissions').service('role');
  const roles = await strapi
    .query('plugin::users-permissions.role')
    .findMany({ limit: 2000 });
  let role = roles.find(isClientRole);

  if (!role) {
    await roleService.createRole({
      name: CLIENT_ROLE_NAME,
      description: 'Authenticated client portal users with product catalog access.',
      type: CLIENT_ROLE_TYPE,
      permissions: {
        'plugin::users-permissions': {
          controllers: {
            user: {
              me: { enabled: true, policy: '' },
            },
          },
        },
      },
    });

    role = await strapi
      .query('plugin::users-permissions.role')
      .findOne({ where: { type: CLIENT_ROLE_TYPE } });
  }

  const fullRole = await roleService.findOne(role.id);
  enableProfileOnlyPermissions(fullRole.permissions);

  await roleService.updateRole(role.id, {
    name: CLIENT_ROLE_NAME,
    description: 'Legacy client role restricted to the authenticated profile endpoint.',
    permissions: fullRole.permissions,
  });

  return role;
};

const restrictProductClientRoles = async (strapi) => {
  const roleService = strapi.plugin('users-permissions').service('role');
  const roles = await strapi
    .query('plugin::users-permissions.role')
    .findMany({ limit: 2000 });
  const productClientRoles = roles.filter(isProductClientRole);

  await Promise.all(
    productClientRoles.map(async (role) => {
      const fullRole = await roleService.findOne(role.id);
      enableProfileOnlyPermissions(fullRole.permissions);
      await roleService.updateRole(role.id, {
        name: fullRole.name,
        description: 'Product portal users; data access is enforced by the frontend BFF.',
        permissions: fullRole.permissions,
      });
    })
  );
};

const assignLinkedUsersToPortalRole = async (strapi, portalRole) => {
  const users = await strapi
    .query('plugin::users-permissions.user')
    .findMany({ populate: ['client', 'role'], limit: 2000 });

  const portalUsers = users.filter(
    (user) =>
      user.client?.id &&
      !isProductClientRole(user.role) && user.role?.type !== 'support'
  );

  await Promise.all(
    portalUsers.map((user) => {
      if (user.role?.id === portalRole.id) return null;

      return strapi.entityService.update('plugin::users-permissions.user', user.id, {
        data: { role: portalRole.id },
      });
    })
  );

  strapi.log.info(
    `Portal Client role is configured with profile-only access; ${portalUsers.length} linked user(s) assigned.`
  );
};

// One-time-compatible backfill for product lines created before client and
// machine deployment were explicit relations. Once client is set, an empty
// machines relation is preserved as an intentional undeployed state.
const backfillProductLineOwnership = async (strapi) => {
  const lines = await strapi.entityService.findMany('api::product-line.product-line', {
    populate: {
      client: { fields: ['id'] },
      machines: { fields: ['id'] },
      author: { populate: { client: { populate: { machines: { fields: ['id'] } } } } },
    },
    limit: 10000,
  });

  let updated = 0;
  for (const line of lines) {
    if (line.client?.id || !line.author?.client?.id) continue;

    const machineIds = (line.author.client.machines || []).map((machine) => machine.id);
    await strapi.entityService.update('api::product-line.product-line', line.id, {
      data: {
        client: line.author.client.id,
        ...(line.machines?.length || !machineIds.length ? {} : { machines: machineIds }),
      },
    });
    updated += 1;
  }

  if (updated) {
    strapi.log.info(`Backfilled client ownership for ${updated} product line(s).`);
  }
};

// Preserve catalogs created while brand lived on ProductLine. The legacy
// ProductLine.brands relation remains readable during the transition, while
// every new portal write stores brand directly on Product.
const backfillProductBrands = async (strapi) => {
  const products = await strapi.entityService.findMany('api::product.product', {
    populate: {
      brand: { fields: ['id'] },
      product_line: { populate: { brands: { fields: ['id'] } } },
    },
    limit: 10000,
  });

  let updated = 0;
  let ambiguous = 0;
  for (const product of products) {
    if (product.brand?.id) continue;
    const legacyBrands = product.product_line?.brands || [];
    if (legacyBrands.length > 1) {
      ambiguous += 1;
      continue;
    }
    const legacyBrand = legacyBrands[0];
    if (!legacyBrand?.id) continue;

    await strapi.entityService.update('api::product.product', product.id, {
      data: { brand: legacyBrand.id },
    });
    updated += 1;
  }

  if (updated) {
    strapi.log.info(`Backfilled brand ownership for ${updated} product(s).`);
  }
  if (ambiguous) {
    strapi.log.warn(
      `Skipped brand backfill for ${ambiguous} product(s) whose legacy product line has multiple brands.`
    );
  }
};

const backfillSplashOwnership = async (strapi) => {
  const root = await strapi.query('plugin::users-permissions.user').findOne({
    where: { username: 'root' },
    select: ['id'],
  });
  const splashes = await strapi.entityService.findMany('api::splash.splash', {
    populate: { author: { fields: ['id'] } },
    limit: 10000,
  });
  const unowned = splashes.filter((splash) => !splash.author?.id);

  if (!unowned.length) return;
  if (!root?.id) {
    strapi.log.warn(
      `Could not backfill ${unowned.length} splash owner(s) because the root user is missing.`
    );
    return;
  }

  await Promise.all(
    unowned.map((splash) =>
      strapi.entityService.update('api::splash.splash', splash.id, {
        data: { author: root.id },
      })
    )
  );
  strapi.log.info(`Assigned ${unowned.length} existing splash(es) to the root user.`);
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
    data: { ...userPayload, password },
  });
};

module.exports = {
  register(/*{ strapi }*/) {},
  async bootstrap({ strapi }) {
    await require('./utils/support-role').ensureSupportRole(strapi);
    const authenticatedRole = await strapi
      .query('plugin::users-permissions.role')
      .findOne({ where: { type: 'authenticated' } });

    if (!authenticatedRole) {
      strapi.log.warn('Authenticated role not found; skipping machine user bootstrap.');
      return;
    }

    await ensureApiPermissions(strapi, authenticatedRole);
    const publicRole = await strapi
      .query('plugin::users-permissions.role')
      .findOne({ where: { type: 'public' } });
    if (publicRole) {
      await ensurePublicApiPermissions(strapi, publicRole);
    }
    await ensureLocalMachineUser(strapi, authenticatedRole);
    await ensureDefaultCurrency(strapi);
    await backfillProductLineOwnership(strapi);
    await backfillProductBrands(strapi);
    await backfillSplashOwnership(strapi);
    await ensureClientRole(strapi);
    await restrictProductClientRoles(strapi);
    const portalRole = await ensurePortalClientRole(strapi);
    await assignLinkedUsersToPortalRole(strapi, portalRole);
    await ensureGoogleProviderConfig(strapi);
  },
};
