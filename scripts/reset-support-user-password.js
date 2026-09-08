'use strict';

// Run from the Strapi project directory. JSON on stdin keeps passwords out of
// shell arguments/history. The immutable identity fields guard against resetting
// the wrong account when this script is used against production.
(async () => {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const credentials = JSON.parse(input);

  if (!credentials.id || !credentials.username || !credentials.email || !credentials.password) {
    throw new Error('id, username, email, and password are required');
  }

  const app = require('@strapi/strapi')();
  try {
    await app.load();
    const users = await app.entityService.findMany('plugin::users-permissions.user', {
      filters: { id: credentials.id },
      populate: ['role'],
      limit: 1,
    });
    const user = users[0];
    if (
      !user ||
      user.username !== credentials.username ||
      user.email !== credentials.email ||
      user.role?.type !== 'support'
    ) {
      throw new Error('The requested account does not match the expected support user');
    }

    const updated = await app
      .plugin('users-permissions')
      .service('user')
      .edit(user.id, { password: credentials.password });
    process.stdout.write(
      JSON.stringify({ id: updated.id, username: updated.username, email: updated.email, role: user.role.type }) + '\n'
    );
  } finally {
    await app.destroy();
  }
})().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
