const path = require('node:path');

// Browser routes should load the SPA, but missing built JS/CSS must never be
// disguised as index.html (which causes misleading MIME-type errors).
function frontendFallback(indexFile, bridgePath = '/device-bridge') {
  return (req, res, next) => {
    const requestedPath = req.path;

    if (
      requestedPath.startsWith('/api') ||
      requestedPath.startsWith('/socket.io') ||
      requestedPath === bridgePath
    ) {
      return next();
    }

    if (
      requestedPath === '/assets' ||
      requestedPath.startsWith('/assets/') ||
      requestedPath === '/downloads' ||
      requestedPath.startsWith('/downloads/') ||
      path.posix.extname(requestedPath)
    ) {
      return res.status(404).type('text/plain').send(
        'Frontend asset not found. Rebuild the frontend and reload the page.'
      );
    }

    // Avoid caching a previous index that refers to a removed hashed asset.
    res.set('Cache-Control', 'no-cache');
    return res.sendFile(indexFile);
  };
}

module.exports = { frontendFallback };
