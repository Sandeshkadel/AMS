function authorizationError(code, message) {
  return Object.assign(new Error(message), { code });
}

/**
 * Session checks must run in the trusted Electron main process, never in
 * the untrusted renderer. AMS Desktop currently has one authorization tier:
 * any signed-in active Desktop user. Fine-grained roles are not available.
 */
function requireDesktopSession(api, event, currentWindow) {
  if (!currentWindow?.webContents || event?.sender !== currentWindow.webContents) {
    throw authorizationError('UNTRUSTED_RENDERER', 'Attendance access is permitted only from the AMS Desktop window.');
  }
  const frameUrl = String(event?.senderFrame?.url || '');
  if (!frameUrl.startsWith('ams://app/')) {
    throw authorizationError('UNTRUSTED_RENDERER', 'Unexpected Desktop frame origin.');
  }
  const session = api?.currentSession?.();
  if (!session?.user?.id || !Number.isSafeInteger(session.sessionId)) {
    throw authorizationError('AUTH_REQUIRED', 'Sign in to AMS Desktop before accessing attendance.');
  }
  return { sessionId: session.sessionId, user: session.user };
}

function assertSameDesktopSession(api, initialSession) {
  const current = api?.currentSession?.();
  if (!current || current.sessionId !== initialSession.sessionId
    || current.user?.id !== initialSession.user.id) {
    throw authorizationError('AUTH_SESSION_CHANGED',
      'The Desktop sign-in changed before attendance import. Sign in and retry.');
  }
}

module.exports = { requireDesktopSession, assertSameDesktopSession };
