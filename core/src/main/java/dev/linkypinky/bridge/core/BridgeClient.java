package dev.linkypinky.bridge.core;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The cross-server item transfer client.
 *
 * <p>Every method performs blocking HTTP and must therefore be called from a
 * background thread. Both front ends do exactly that (Folia's async scheduler,
 * Forge's executor) and hop back onto the game thread to touch inventories.</p>
 */
public final class BridgeClient {

    private final BridgeSettings settings;
    private final BridgeTransport transport;
    private final int maxAttempts;

    public BridgeClient(BridgeSettings settings) {
        this(settings, new BridgeTransport.Http(settings.timeout()), 2);
    }

    public BridgeClient(BridgeSettings settings, BridgeTransport transport) {
        this(settings, transport, 2);
    }

    public BridgeClient(BridgeSettings settings, BridgeTransport transport, int maxAttempts) {
        this.settings = settings;
        this.transport = transport;
        this.maxAttempts = Math.max(1, maxAttempts);
    }

    public BridgeSettings settings() {
        return settings;
    }

    /** Parks a payload and mints a claim key. */
    public BridgeResult<Receipts.Send> send(PlayerRef owner, TransferPayload payload,
                                            String note, PlayerRef recipient, Integer ttlMinutes) {
        if (payload == null || payload.isEmpty()) {
            return BridgeResult.failure("empty", "There is nothing to send.");
        }
        Map<String, Object> body = Json.object();
        body.put("player", owner.toJson());
        if (recipient != null) {
            body.put("recipient", recipient.toJson());
        }
        body.put("payload", payload.toJson());
        if (note != null && !note.isBlank()) {
            body.put("note", note.length() > 200 ? note.substring(0, 200) : note);
        }
        if (ttlMinutes != null) {
            body.put("ttlMinutes", ttlMinutes);
        }
        return unwrap(call("POST", "send", body), Receipts.Send::fromJson,
                "The bridge sent an unreadable receipt.");
    }

    /** Redeems a claim key; on success the payload is already consumed server-side. */
    public BridgeResult<Receipts.Claim> claim(PlayerRef player, String key) {
        return claim(player, key, 0, false);
    }

    /**
     * @param dataVersion           the caller's Minecraft data version; the bridge refuses
     *                              to hand over item data recorded on an incompatible version
     * @param allowVersionMismatch  take the risk anyway (player explicitly forced it)
     */
    public BridgeResult<Receipts.Claim> claim(PlayerRef player, String key, int dataVersion,
                                              boolean allowVersionMismatch) {
        String canonical = ClaimKey.normalize(key);
        if (canonical == null) {
            return BridgeResult.failure("invalid_key", "Keys look like ABCD-1234.");
        }
        Map<String, Object> body = Json.object();
        body.put("player", player.toJson());
        body.put("key", canonical);
        if (dataVersion > 0) {
            body.put("dataVersion", dataVersion);
        }
        if (allowVersionMismatch) {
            body.put("allowVersionMismatch", true);
        }
        return unwrap(call("POST", "claim", body), Receipts.Claim::fromJson,
                "The bridge sent an unreadable payload.");
    }

    /** Lists the caller's pending keys (outgoing and gifted/incoming). */
    public BridgeResult<List<Receipts.InboxEntry>> inbox(PlayerRef player, int limit) {
        String path = "inbox?uuid=" + player.uuid() + "&limit=" + Math.min(Math.max(limit, 1), 100);
        return unwrap(call("GET", path, null), Receipts.InboxEntry::listFromJson,
                "The bridge sent an unreadable inbox.");
    }

    /** Cancels a pending key, returning the items to the void (they are not refunded). */
    public BridgeResult<Void> cancel(PlayerRef player, String key) {
        String canonical = ClaimKey.normalize(key);
        if (canonical == null) {
            return BridgeResult.failure("invalid_key", "Keys look like ABCD-1234.");
        }
        Map<String, Object> body = Json.object();
        body.put("player", player.toJson());
        body.put("key", canonical);
        BridgeResult<Map<String, Object>> result = call("POST", "cancel", body);
        return result.ok() ? BridgeResult.success(null)
                : BridgeResult.failure(result.error(), result.message());
    }

    /** Version/status probe, handy for an admin command. */
    public BridgeResult<Map<String, Object>> health() {
        return call("GET", "health", null);
    }

    // ------------------------------------------------------------------ gifts

    /**
     * Approves a gift addressed to {@code player}. `staff` must only be true when
     * the running server has actually checked the sender's permissions.
     */
    public BridgeResult<Receipts.Approval> approve(PlayerRef player, String key, boolean staff) {
        String canonical = ClaimKey.normalize(key);
        if (canonical == null) {
            return BridgeResult.failure("invalid_key", "Keys look like ABCD-1234.");
        }
        Map<String, Object> body = Json.object();
        body.put("player", player.toJson());
        body.put("key", canonical);
        body.put("staff", staff);
        return unwrap(call("POST", "approve", body), Receipts.Approval::fromJson,
                "The bridge sent an unreadable approval.");
    }

    /** Refuses a gift; the payload is destroyed by the backend. */
    public BridgeResult<Void> reject(PlayerRef player, String key, boolean staff, String reason) {
        String canonical = ClaimKey.normalize(key);
        if (canonical == null) {
            return BridgeResult.failure("invalid_key", "Keys look like ABCD-1234.");
        }
        Map<String, Object> body = Json.object();
        body.put("player", player.toJson());
        body.put("key", canonical);
        body.put("staff", staff);
        if (reason != null && !reason.isBlank()) {
            body.put("reason", reason.length() > 200 ? reason.substring(0, 200) : reason);
        }
        BridgeResult<Map<String, Object>> result = call("POST", "reject", body);
        return result.ok() ? BridgeResult.success(null)
                : BridgeResult.failure(result.error(), result.message());
    }

    /** Resolves a Minecraft name to an account the bridge has seen before. */
    public BridgeResult<Receipts.KnownPlayer> resolvePlayer(String name) {
        if (name == null || name.isBlank()) {
            return BridgeResult.failure("invalid_request", "Which player?");
        }
        String path = "players?name=" + java.net.URLEncoder.encode(name.trim(), java.nio.charset.StandardCharsets.UTF_8);
        return unwrap(call("GET", path, null), Receipts.KnownPlayer::fromJson,
                "The bridge sent an unreadable player.");
    }

    // ------------------------------------------------------------ mutual trust

    /** Lists the accounts this player can exchange items with without approval. */
    public BridgeResult<List<Receipts.TrustedPeer>> trustedPeers(PlayerRef player) {
        return unwrap(call("GET", "trust?uuid=" + player.uuid(), null), Receipts.TrustedPeer::listFromJson,
                "The bridge sent an unreadable trust list.");
    }

    /** Revokes mutual trust in both directions. */
    public BridgeResult<Boolean> untrust(PlayerRef player, PlayerRef other) {
        Map<String, Object> body = Json.object();
        body.put("player", player.toJson());
        body.put("otherUuid", other.uuid());
        BridgeResult<Map<String, Object>> result = call("POST", "untrust", body);
        if (result.failed()) {
            return BridgeResult.failure(result.error(), result.message());
        }
        return BridgeResult.success(Json.asBoolean(result.value().get("removed"), false));
    }

    // ------------------------------------------------------------------ http

    private Map<String, String> headers() {
        Map<String, String> headers = new LinkedHashMap<>();
        headers.put("content-type", "application/json");
        headers.put("accept", "application/json");
        headers.put("x-bridge-server", settings.serverId());
        headers.put("authorization", "Bearer " + settings.token());
        headers.put("user-agent", BridgeSettings.DEFAULT_USER_AGENT);
        return headers;
    }

    private BridgeResult<Map<String, Object>> call(String method, String path, Map<String, Object> body) {
        String encoded = body == null ? null : Json.write(body);
        BridgeResult<Map<String, Object>> last = null;

        for (int attempt = 1; attempt <= maxAttempts; attempt++) {
            try {
                BridgeTransport.Response response =
                        transport.execute(method, settings.url(path), headers(), encoded);

                if (response.status() >= 200 && response.status() < 300) {
                    return BridgeResult.success(parseObject(response.body()));
                }

                last = failureFrom(response);
                if (!retryable(response.status()) || attempt == maxAttempts) {
                    return last;
                }
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                return BridgeResult.failure("network", "Interrupted while talking to the bridge.");
            } catch (Exception error) {
                last = BridgeResult.failure("network",
                        "Could not reach the bridge: " + (error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage()));
                if (attempt == maxAttempts) {
                    return last;
                }
            }
            backoff(attempt);
        }
        return last == null ? BridgeResult.failure("network", "The bridge did not respond.") : last;
    }

    private static void backoff(int attempt) {
        try {
            Thread.sleep(Math.min(250L * attempt, 1000L));
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        }
    }

    private static boolean retryable(int status) {
        return status == 408 || status == 429 || status >= 500;
    }

    private static Map<String, Object> parseObject(String body) {
        if (body == null || body.isBlank()) {
            return Json.object();
        }
        try {
            return Json.parseObject(body);
        } catch (RuntimeException error) {
            throw new BridgeException("bad_response", "The bridge replied with something that is not JSON.");
        }
    }

    private static BridgeResult<Map<String, Object>> failureFrom(BridgeTransport.Response response) {
        String code = codeForStatus(response.status());
        String message = null;
        try {
            Map<String, Object> parsed = Json.parseObject(response.body());
            code = Json.asString(parsed.get("error"), code);
            message = Json.asString(parsed.get("message"), null);
        } catch (RuntimeException ignored) {
            // non-JSON error page (proxy, gateway, ...)
        }
        if (message == null) {
            message = switch (response.status()) {
                case 401, 403 -> "This server is not authorised to use the bridge.";
                case 404 -> "That key does not exist.";
                case 409 -> "That key was already claimed or you have too many pending keys.";
                case 410 -> "That key has expired.";
                case 413 -> "That transfer is too large.";
                case 429 -> "You are sending too fast, try again in a minute.";
                default -> "The bridge returned HTTP " + response.status() + ".";
            };
        }
        return BridgeResult.failure(code, message);
    }

    private static String codeForStatus(int status) {
        return switch (status) {
            case 400 -> "invalid_request";
            case 401, 403 -> "auth_failed";
            case 404 -> "not_found";
            case 409 -> "already_claimed";
            case 410 -> "expired";
            case 413 -> "too_large";
            case 429 -> "rate_limited";
            default -> status >= 500 ? "internal" : "bridge_error";
        };
    }

    private static <T> BridgeResult<T> unwrap(BridgeResult<Map<String, Object>> raw,
                                              java.util.function.Function<Map<String, Object>, T> mapper,
                                              String unreadableMessage) {
        if (raw.failed()) {
            return BridgeResult.failure(raw.error(), raw.message());
        }
        try {
            return BridgeResult.success(mapper.apply(raw.value()));
        } catch (RuntimeException error) {
            return BridgeResult.failure("bad_response", unreadableMessage);
        }
    }
}

