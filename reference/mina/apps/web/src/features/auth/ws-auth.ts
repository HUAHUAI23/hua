/**
 * Close code the API uses when a websocket fails authentication or
 * authorization after the upgrade (policy violation). Clients must
 * not auto-reconnect on it — the credential will not get better by
 * retrying.
 */
export const WS_POLICY_VIOLATION_CLOSE_CODE = 1008

/**
 * Browser websocket connections authenticate with the HttpOnly
 * session cookie. The subprotocol list only negotiates the Mina channel;
 * non-browser clients may still send `mina-token.*` themselves.
 */
export const wsAuthProtocols = (channel: string): string[] => [channel]
