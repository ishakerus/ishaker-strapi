'use strict';

// Support is a full content operator: every content-API action on every api::
// type is granted, deletion included, so a machine or a product line can be
// removed together with its children (cells, products, circles, splashes) and a
// new product can be created even when it needs a new brand/taste/cup on the
// way. Custom machine actions (putCellState, putFreeMode, applyPreset, ...) are
// covered by the same blanket rule, which is what "edit all machine data"
// means in practice.
//
// Deliberately still out of reach: account administration (creating, editing or
// deleting users and roles). Everything else is open by request.
const isSupportAction = (type, controller, action) => {
  if (type.startsWith('api::')) return true;
  if (type === 'plugin::users-permissions' && controller === 'role') {
    return ['find', 'findOne'].includes(action);
  }
  if (type === 'plugin::users-permissions' && controller === 'user') {
    return ['me', 'find', 'findOne'].includes(action);
  }
  if (type === 'plugin::upload' && controller === 'content-api') {
    return ['find', 'findOne', 'upload', 'destroy'].includes(action);
  }
  if (type === 'plugin::i18n' && controller === 'locales') {
    return ['listLocales', 'createLocale', 'updateLocale', 'deleteLocale'].includes(action);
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
    description: 'Dashboard support: full read/create/update/delete on every content type, including cascade deletion of machines and product lines and all custom machine actions. No account administration.',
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

module.exports = { isSupportAction, ensureSupportRole, createSupportUser };
