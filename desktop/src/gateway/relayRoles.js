/**
 * One AMS Desktop installation has one Ed25519 identity.
 * It must not advertise that same identity as both an office Gateway
 * and a remote client on the hosted service.
 */
function relayRoles(config = {}) {
  const relayUrl = String(config.relay_url || '').trim();
  const office = config.gateway_enabled === true && !!relayUrl;
  const remote = !office && !!relayUrl;
  return Object.freeze({
    office,
    remote,
    officeRelayUrl: office ? relayUrl : '',
    remoteRelayUrl: remote ? relayUrl : '',
  });
}

module.exports = { relayRoles };
