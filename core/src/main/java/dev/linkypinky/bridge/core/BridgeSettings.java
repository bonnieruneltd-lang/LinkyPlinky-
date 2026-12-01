package dev.linkypinky.bridge.core;

import java.time.Duration;
import java.util.regex.Pattern;

/**
 * Everything a game server needs to talk to the bridge.
 *
 * <p>Note what is <em>not</em> here: the Supabase service key. Game servers
 * authenticate with their own per-server token, which an operator can rotate
 * without touching the cloud configuration.</p>
 */
public record BridgeSettings(
        String endpoint,
        String serverId,
        String token,
        Duration timeout,
        boolean allowInsecureHttp
) {

    private static final Pattern SERVER_ID = Pattern.compile("^[a-z0-9][a-z0-9_-]{1,31}$");
    public static final String DEFAULT_USER_AGENT = "ItemBridge/1.0";

    public BridgeSettings {
        if (endpoint == null || endpoint.isBlank()) {
            throw new IllegalArgumentException("bridge.endpoint is not configured");
        }
        endpoint = endpoint.trim().replaceAll("/+$", "");
        if (!(endpoint.startsWith("https://") || (allowInsecureHttp && endpoint.startsWith("http://")))) {
            throw new IllegalArgumentException(
                    "bridge.endpoint must be an https:// URL (got " + endpoint + ")");
        }
        if (serverId == null || !SERVER_ID.matcher(serverId).matches()) {
            throw new IllegalArgumentException(
                    "bridge.server-id must be 2..32 chars of [a-z0-9_-], got " + serverId);
        }
        if (token == null || token.length() < 24) {
            throw new IllegalArgumentException(
                    "bridge.token looks invalid (expected at least 24 characters)");
        }
        timeout = timeout == null ? Duration.ofSeconds(15) : timeout;
    }

    public static BridgeSettings of(String endpoint, String serverId, String token) {
        return new BridgeSettings(endpoint, serverId, token, Duration.ofSeconds(15), false);
    }

    public String url(String path) {
        return endpoint + "/" + (path.startsWith("/") ? path.substring(1) : path);
    }

    /** Never log the raw token. */
    public String describe() {
        return serverId + " -> " + endpoint + " (token …" + token.substring(token.length() - 4) + ")";
    }
}
