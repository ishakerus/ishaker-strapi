'use strict';

// Child rows belong to the machine/preset editors. Deletion is never granted.
const WRITABLE_APIS = new Set([
  'machine', 'machine-cell', 'currency', 'preset', 'preset-cell',
  'language', 'translation', 'translation-entry', 'translation-set', 'voice-clip',
  'product', 'product-line', 'tutorial',
]);

const isSupportAction = (type, controller, action) => {
  if (type.startsWith('api::')) {
    if (['find', 'findOne'].includes(action)) return true;
    if (WRITABLE_APIS.has(type.slice(5)) && ['create', 'update'].includes(action)) return true;
    if (type === 'api::machine' && ['setFreeMode', 'applyPreset'].includes(action)) return true;
    if (type === 'api::support-audit' && action === 'record') return true;
  }
  if (type === 'plugin::users-permissions' && controller === 'role') {
    return ['find', 'findOne'].includes(action);
  }
  if (type === 'plugin::users-permissions' && controller === 'user') {
    return ['me', 'find', 'findOne'].includes(action);
  }
  if (type === 'plugin::upload' && controller === 'content-api') {
    return ['find', 'findOne', 'upload'].includes(action);
  }
  if (type === 'plugin::i18n' && controller === 'locales') {
    return ['listLocales', 'createLocale', 'updateLocale'].includes(action);
  }
  return false;
};

const ensureSupportRole = async (strapi) => {
  const roles = strapi.query('plugin::users-permissions.role');
  const service = strapi.plugin('users-permissions').service('role');
  let role = await roles.findOne({ where: { type: 'support' } });
  if (!role) {
    await service.createRole({ name: 'Support', type: 'support', permissions: {} });
    role = await roles.findOne({ where: { type: 'support' } });
  }
  const full = await service.findOne(role.id);
  for (const [type, group] of Object.entries(full.permissions)) {
    for (const [controller, actions] of Object.entries(group.controllers || {})) {
      for (const [action, permission] of Object.entries(actions)) {
        permission.enabled = isSupportAction(type, controller, action);
        permission.policy = '';
      }
    }
  }
  await service.updateRole(role.id, {
    name: 'Support',
    description: 'Dashboard support: read all content; create/update machines, currencies, presets, localization, products, product lines and tutorials. No deletion or account administration.',
    permissions: full.permissions,
  });
  return role;
};

// Explicit provisioning only: never reset passwords or unblock accounts on boot.
const createSupportUser = async (strapi, { username, email, password }) => {
  if (!username || !email || !password || password.length < 16) {
    throw new Error('A username, email and password of at least 16 characters are required.');
  }
  const existing = await strapi.query('plugin::users-permissions.user').findOne({
    where: { $or: [{ username: { $eqi: username } }, { email: email.toLowerCase() }] },
  });
  if (existing) throw new Error('This username or email already exists; no account was changed.');
  const role = await ensureSupportRole(strapi);
  return strapi.plugin('users-permissions').service('user').add({
    username, email: email.toLowerCase(), password, provider: 'local',
    confirmed: true, blocked: false, role: role.id,
  });
};

module.exports = { WRITABLE_APIS, isSupportAction, ensureSupportRole, createSupportUser };
