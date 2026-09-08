'use strict';

// Run from the Strapi project directory. JSON on stdin keeps passwords out of
// shell arguments/history. No existing user is modified by this command.
const { createSupportUser } = require('../src/utils/support-role');
(async () => {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const credentials = JSON.parse(input);
  const app = require('@strapi/strapi')();
  try {
    await app.load();
    const user = await createSupportUser(app, credentials);
    process.stdout.write(JSON.stringify({ id: user.id, username: user.username, email: user.email, role: user.role.type }) + '\n');
  } finally { await app.destroy(); }
})().catch((error) => { console.error(error.message); process.exitCode = 1; });
