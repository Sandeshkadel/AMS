'use strict';

/**
 * Creates a standardized HTTP 405 handler for disabled/legacy endpoints.
 * Keeps existing error codes and messages intact for older client compatibility.
 */
function disabledMethodHandler(error, code) {
  const payload = code ? { code, error } : { error };
  return (_req, res) => res.status(405).json(payload);
}

module.exports = { disabledMethodHandler };
