const cors = require('cors');

function normalizeOrigin(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}

function configuredOrigins() {
  return String(process.env.FRONTEND_URL || 'http://localhost:5174')
    .split(',')
    .map(normalizeOrigin)
    .filter(Boolean);
}

function configureCors() {
  const allowedOrigins = configuredOrigins();

  return cors({
    origin(origin, callback) {
      // Non-browser clients may omit Origin. Browser origins stay restricted
      // to the explicitly configured frontend origin(s).
      if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
      return callback(new Error('CORS origin is not allowed.'));
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
    allowedHeaders: ['Content-Type'],
    credentials: true,
  });
}

module.exports = configureCors;
module.exports.configuredOrigins = configuredOrigins;
module.exports.normalizeOrigin = normalizeOrigin;
