// Use data observed by the trusted origin/reverse proxy on a content-free challenge.
// The adapter must enumerate every source-address field in its stack, split address lists and
// return null on a malformed observation. Keep raw observations out of logs and AI outputs.
export function acceptsRelayObservation(observation, expectedPeers, expectedForwardedValues) {
  if (!observation || observation.authenticated !== true || !expectedPeers.has(observation.peer) ||
      !Array.isArray(observation.forwardedValues)) return false;
  return observation.forwardedValues.every(value =>
    typeof value === 'string' && value.length > 0 && expectedForwardedValues.has(value));
}
