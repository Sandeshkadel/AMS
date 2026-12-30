require('dotenv').config();

const {
  initDatabase,
  saveDatabase,
} = require('../config/database');
const {
  ensureAuthSchema,
  resetUserPassword,
} = require('../services/authService');

async function main() {
  const username = process.env.AUTH_RESET_USERNAME || process.env.AUTH_ADMIN_USERNAME || 'admin';
  const password = process.env.AUTH_RESET_PASSWORD;

  if (!password) {
    throw new Error(
      'Set AUTH_RESET_PASSWORD to the new password before running auth:reset-password.'
    );
  }

  await initDatabase();
  ensureAuthSchema();
  const user = await resetUserPassword(username, password);
  saveDatabase();

  console.log(`Password reset successfully for "${user.username}". Existing sessions were revoked.`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
