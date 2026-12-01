package dev.linkypinky.bridge.core;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** Successful results returned by {@link BridgeClient}. */
public final class Receipts {

    private Receipts() {
    }

    /** What the player gets back after parking items; the key is the ticket. */
    public record Send(String key, String transferId, Instant expiresAt, int itemCount, int pending,
                       boolean requiresApproval) {
        public static Send fromJson(Map<String, Object> body) {
            String key = Json.asString(body.get("key"), null);
            if (key == null) {
                throw new Json.JsonException("bridge response is missing a claim key");
            }
            return new Send(
                    key,
                    Json.asString(body.get("transferId"), null),
                    parseInstant(Json.asString(body.get("expiresAt"), null)),
                    Json.asInt(body.get("itemCount"), 0),
                    Json.asInt(body.get("pending"), 0),
                    Json.asBoolean(body.get("requiresApproval"), true));
        }

        /** False when the two accounts already trust each other, so no accept step. */
        public boolean trustedPair() {
            return !requiresApproval;
        }
    }

    /** One half of a mutual-trust pair. */
    public record TrustedPeer(String uuid, String name, Instant since, Instant expiresAt) {
        public static List<TrustedPeer> listFromJson(Map<String, Object> body) {
            List<TrustedPeer> peers = new ArrayList<>();
            List<Object> rows = Json.asList(body.get("trusted"));
            if (rows == null) {
                return peers;
            }
            for (Object row : rows) {
                Map<String, Object> map = Json.asMap(row);
                if (map == null) {
                    continue;
                }
                peers.add(new TrustedPeer(
                        Json.asString(map.get("uuid"), "?"),
                        Json.asString(map.get("name"), "?"),
                        parseInstant(Json.asString(map.get("since"), null)),
                        parseInstant(Json.asString(map.get("expiresAt"), null))));
            }
            return peers;
        }
    }

    /** The redeemed payload: what actually goes into the player's inventory. */
    public record Claim(String key, String transferId, TransferPayload payload) {
        public static Claim fromJson(Map<String, Object> body) {
            TransferPayload payload = TransferPayload.fromJson(body.get("payload"));
            return new Claim(
                    Json.asString(body.get("key"), null),
                    Json.asString(body.get("transferId"), null),
                    payload);
        }
    }

    /** One row of the player's mailbox. */
    public record InboxEntry(
            String key,
            String direction,
            /** {@code pending}, {@code approved} or {@code awaiting_approval} */
            String state,
            boolean requiresApproval,
            /** the other account involved: recipient for outgoing, sender for incoming */
            String counterparty,
            String sourceServer,
            int itemCount,
            String note,
            Instant expiresAt,
            long expiresInSeconds
    ) {
        public boolean awaitingApproval() {
            return "awaiting_approval".equals(state);
        }

        public static List<InboxEntry> listFromJson(Map<String, Object> body) {
            List<InboxEntry> entries = new ArrayList<>();
            List<Object> rows = Json.asList(body.get("transfers"));
            if (rows == null) {
                return entries;
            }
            for (Object row : rows) {
                Map<String, Object> map = Json.asMap(row);
                if (map == null) {
                    continue;
                }
                entries.add(new InboxEntry(
                        Json.asString(map.get("key"), "?"),
                        Json.asString(map.get("direction"), "outgoing"),
                        Json.asString(map.get("state"), "pending"),
                        Json.asBoolean(map.get("requiresApproval"), false),
                        Json.asString(map.get("counterparty"), "?"),
                        Json.asString(map.get("sourceServer"), "?"),
                        Json.asInt(map.get("itemCount"), 0),
                        Json.asString(map.get("note"), null),
                        parseInstant(Json.asString(map.get("expiresAt"), null)),
                        Json.asLong(map.get("expiresInSeconds"), 0L)));
            }
            return entries;
        }
    }

    /** The answer to an approve/reject call. */
    public record Approval(String key, String policy, String approvedBy) {
        public static Approval fromJson(Map<String, Object> body) {
            return new Approval(
                    Json.asString(body.get("key"), null),
                    Json.asString(body.get("policy"), "unknown"),
                    Json.asString(body.get("approvedBy"), "recipient"));
        }
    }

    /** A name resolved to a bridge account. */
    public record KnownPlayer(String uuid, String name) {
        public static KnownPlayer fromJson(Map<String, Object> body) {
            String uuid = Json.asString(body.get("uuid"), null);
            String name = Json.asString(body.get("name"), null);
            if (uuid == null || name == null) {
                throw new Json.JsonException("bridge response is missing the player");
            }
            return new KnownPlayer(uuid, name);
        }
    }

    static Instant parseInstant(String text) {
        if (text == null || text.isBlank()) {
            return null;
        }
        try {
            return Instant.parse(text);
        } catch (RuntimeException ignored) {
            return null;
        }
    }
}
