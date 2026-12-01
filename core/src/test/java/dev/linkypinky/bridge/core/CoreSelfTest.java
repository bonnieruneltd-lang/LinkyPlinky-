package dev.linkypinky.bridge.core;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * Dependency-free test harness for the shared core.
 *
 * <p>Run with {@code ./gradlew :core:selfTest} or directly with javac/java.
 * It exits non-zero on failure so CI can gate on it.</p>
 */
public final class CoreSelfTest {

    private static int checks;
    private static final List<String> FAILURES = new ArrayList<>();

    public static void main(String[] args) {
        jsonSuite();
        claimKeySuite();
        payloadSuite();
        playerSuite();
        settingsSuite();
        clientSuite();

        System.out.println();
        if (FAILURES.isEmpty()) {
            System.out.println("CoreSelfTest: " + checks + " checks passed");
            return;
        }
        System.out.println("CoreSelfTest: " + FAILURES.size() + " FAILED of " + checks);
        for (String failure : FAILURES) {
            System.out.println("  - " + failure);
        }
        System.exit(1);
    }

    // ------------------------------------------------------------------ suites

    private static void jsonSuite() {
        section("json");
        Map<String, Object> object = Json.object();
        object.put("name", "diamond \"sword\"");
        object.put("count", 5L);
        object.put("ratio", 1.5d);
        object.put("flag", true);
        object.put("nothing", null);
        object.put("list", List.of("a", "b"));
        Map<String, Object> nested = Json.object();
        nested.put("deep", 1L);
        object.put("nested", nested);

        String encoded = Json.write(object);
        Map<String, Object> decoded = Json.parseObject(encoded);

        check("string escaping survives a round trip", "diamond \"sword\"".equals(Json.asString(decoded.get("name"), null)));
        check("integers stay integral", Json.asLong(decoded.get("count"), -1) == 5L);
        check("doubles survive", Math.abs(1.5d - ((Number) decoded.get("ratio")).doubleValue()) < 1e-9);
        check("booleans survive", Json.asBoolean(decoded.get("flag"), false));
        check("nulls survive", decoded.containsKey("nothing") && decoded.get("nothing") == null);
        check("arrays survive", Json.asList(decoded.get("list")).size() == 2);
        check("nested objects survive", Json.asLong(Json.asMap(decoded.get("nested")).get("deep"), -1) == 1L);
        check("unicode is escaped to ascii", encoded.chars().allMatch(c -> c < 128));

        Map<String, Object> unicode = Json.parseObject("{\"k\":\"\\u00e9\\n\"}");
        check("unicode escapes and newline decode", "\u00e9\n".equals(unicode.get("k")));

        check("trailing data is rejected", throwsJson("{\"a\":1} garbage"));
        check("unterminated object is rejected", throwsJson("{\"a\":1"));
        check("bad literal is rejected", throwsJson("tru"));
    }

    private static void claimKeySuite() {
        section("claim keys");
        check("normalises lowercase", "AB12-CD34".equals(ClaimKey.normalize("ab12cd34")));
        check("accepts the dashed form", "AB12-CD34".equals(ClaimKey.normalize("AB12-CD34")));
        check("strips spaces", "AB12-CD34".equals(ClaimKey.normalize(" AB12 CD34 ")));
        check("maps look-alikes", "1100-2345".equals(ClaimKey.normalize("ILoU2345")));
        check("rejects short keys", ClaimKey.normalize("ABC-123") == null);
        check("rejects empty", ClaimKey.normalize("") == null);
        check("rejects null", ClaimKey.normalize(null) == null);
        check("rejects illegal characters", ClaimKey.normalize("AB#$CD34") == null);
        check("canonical check", ClaimKey.isCanonical("AB12-CD34") && !ClaimKey.isCanonical("ab12cd34"));
    }


    private static void payloadSuite() {
        section("payload");
        TransferPayload payload = TransferPayload.of("1.21.1", 3955, "folia", List.of(
                new ItemDto("minecraft:diamond_sword", 1, "CgA=", 0),
                new ItemDto("minecraft:golden_apple", 12, "")));
        String encoded = Json.write(payload.toJson());
        TransferPayload decoded = TransferPayload.fromJson(Json.parse(encoded));

        check("format is preserved", decoded.format() == TransferPayload.CURRENT_FORMAT);
        check("version metadata is preserved", "1.21.1".equals(decoded.mcVersion()) && decoded.dataVersion() == 3955);
        check("all items survive", decoded.itemCount() == 2);
        check("nbt is preserved", "CgA=".equals(decoded.items().get(0).nbt()));
        check("empty nbt is omitted", !encoded.contains("\"nbt\":\"\""));
        check("slot is preserved when present", decoded.items().get(0).slot() != null && decoded.items().get(0).slot() == 0);
        check("slot is absent when unknown", decoded.items().get(1).slot() == null);

        check("unknown format is refused", throwsRuntime(() ->
                TransferPayload.fromJson(Json.parse("{\"format\":99,\"items\":[]}"))));
        check("count bounds are enforced", throwsRuntime(() -> new ItemDto("minecraft:stone", 0, "")));
        check("ids are required", throwsRuntime(() -> new ItemDto("", 1, "")));
    }

    private static void playerSuite() {
        section("players");
        PlayerRef player = new PlayerRef("11111111-1111-4111-8111-111111111111", "Alice");
        check("uuid is lowercased", player.uuid().equals("11111111-1111-4111-8111-111111111111"));
        check("bad uuid is rejected", throwsRuntime(() -> new PlayerRef("alice", "Alice")));
        check("bad name is rejected", throwsRuntime(() -> new PlayerRef(
                "11111111-1111-4111-8111-111111111111", "not a name!")));
    }

    private static void settingsSuite() {
        section("settings");
        BridgeSettings settings = BridgeSettings.of("https://demo.supabase.co/functions/v1/bridge/", "folia-main",
                "tok_folia_aaaaaaaaaaaaaaaaaaaa");
        check("trailing slash is trimmed", settings.url("send").equals("https://demo.supabase.co/functions/v1/bridge/send"));
        check("path handles a leading slash", settings.url("/claim").endsWith("/bridge/claim"));
        check("token is masked in logs", settings.describe().contains("aaaa")
                && !settings.describe().contains("aaaaaaaaaaaaaaaaaaaa"));
        check("plain http is refused", throwsRuntime(() -> BridgeSettings.of("http://insecure", "folia-main", "tok_folia_aaaaaaaaaaaaaaaaaaaa")));
        check("short tokens are refused", throwsRuntime(() -> BridgeSettings.of("https://x.supabase.co", "folia-main", "short")));
        check("bad server ids are refused", throwsRuntime(() -> BridgeSettings.of("https://x.supabase.co", "Folia Main!", "tok_folia_aaaaaaaaaaaaaaaaaaaa")));
    }

    private static void clientSuite() {
        section("client");
        PlayerRef alice = new PlayerRef("11111111-1111-4111-8111-111111111111", "Alice");
        TransferPayload payload = TransferPayload.of("1.21.1", 3955, "folia",
                List.of(new ItemDto("minecraft:diamond", 5, "")));

        // --- happy path -----------------------------------------------------
        FakeTransport ok = new FakeTransport("200", """
                {"ok":true,"key":"AB12-CD34","transferId":"t-1","expiresAt":"2030-01-01T00:00:00Z","itemCount":1,"pending":2}
                """);
        BridgeResult<Receipts.Send> send = client(ok).send(alice, payload, "hello", null, 60);
        check("send succeeds", send.ok());
        check("send returns the key", "AB12-CD34".equals(send.value().key()));
        check("send reports pending count", send.value().pending() == 2);
        check("send posts to /send", ok.lastUrl.endsWith("/bridge/send"));
        check("send authenticates with the server token", "Bearer tok_test_aaaaaaaaaaaaaaaaaaaa".equals(ok.lastHeaders.get("authorization")));
        check("send advertises the server id", "folia-main".equals(ok.lastHeaders.get("x-bridge-server")));
        check("send serialises the payload", ok.lastBody.contains("\"minecraft:diamond\""));
        check("send includes the note", ok.lastBody.contains("\"note\":\"hello\""));
        check("send includes the ttl", ok.lastBody.contains("\"ttlMinutes\":60"));

        // --- server side rejections -----------------------------------------
        BridgeResult<Receipts.Claim> denied = client(new FakeTransport("403",
                "{\"ok\":false,\"error\":\"not_yours\",\"message\":\"That key belongs to a different account.\"}"))
                .claim(alice, "ab12cd34");
        check("403 becomes a failure", denied.failed());
        check("error code is preserved", "not_yours".equals(denied.error()));
        check("message is preserved", denied.message().contains("different account"));

        BridgeResult<Receipts.Claim> missing = client(new FakeTransport("404", "not json at all")).claim(alice, "AB12-CD34");
        check("non-json 404 falls back to a status code", "not_found".equals(missing.error()));
        check("non-json 404 still has a message", missing.message() != null && !missing.message().isBlank());

        // --- malformed key short circuits -----------------------------------
        FakeTransport untouched = new FakeTransport("200", "{}");
        BridgeResult<Receipts.Claim> badKey = client(untouched).claim(alice, "hello");
        check("bad keys never hit the network", untouched.calls == 0);
        check("bad keys report invalid_key", "invalid_key".equals(badKey.error()));

        // --- retry on 503 ----------------------------------------------------
        FakeTransport flaky = new FakeTransport("503", "{\"error\":\"internal\"}", "200", """
                {"ok":true,"key":"AB12-CD34","payload":{"format":1,"items":[{"id":"minecraft:diamond","count":5}]}}
                """);
        BridgeResult<Receipts.Claim> retried = client(flaky).claim(alice, "AB12-CD34", 3955, true);
        check("503 is retried", flaky.calls == 2);
        check("retry eventually succeeds", retried.ok());
        check("payload is decoded", retried.value().payload().itemCount() == 1);
        check("payload keeps the item", "minecraft:diamond".equals(retried.value().payload().items().get(0).id()));
        check("data version is forwarded", flaky.lastBody.contains("\"dataVersion\":3955"));
        check("force flag is forwarded", flaky.lastBody.contains("\"allowVersionMismatch\":true"));

        // --- network failure --------------------------------------------------
        FakeTransport down = new FakeTransport();
        down.throwOnCall = true;
        BridgeResult<Receipts.Send> offline = client(down).send(alice, payload, null, null, null);
        check("network errors are reported", "network".equals(offline.error()));
        check("network errors are retried", down.calls == 2);

        // --- malformed success body ------------------------------------------
        BridgeResult<Receipts.Send> garbled = client(new FakeTransport("200", "{\"ok\":true}")).send(alice, payload, null, null, null);
        check("a receipt without a key is rejected", "bad_response".equals(garbled.error()));

        // --- inbox -------------------------------------------------------------
        BridgeResult<List<Receipts.InboxEntry>> inbox = client(new FakeTransport("200", """
                {"ok":true,"transfers":[{"key":"AB12-CD34","transferId":"t-1","direction":"incoming","sourceServer":"forge-main","itemCount":3,"note":null,"expiresAt":"2030-01-01T00:00:00Z","expiresInSeconds":600}]}
                """)).inbox(alice, 10);
        check("inbox parses", inbox.ok() && inbox.value().size() == 1);
        check("inbox direction is preserved", "incoming".equals(inbox.value().get(0).direction()));
        check("inbox countdown is preserved", inbox.value().get(0).expiresInSeconds() == 600);

        // --- health ------------------------------------------------------------
        BridgeResult<Map<String, Object>> health = client(new FakeTransport("200", "{\"ok\":true,\"stats\":{\"servers\":2}}")).health();
        check("health parses", health.ok() && Json.asMap(health.value().get("stats")) != null);

        // --- gifting ------------------------------------------------------------
        FakeTransport giftTransport = new FakeTransport("200", """
                {"ok":true,"transfers":[{"key":"GIFT-0001","transferId":"t-2","direction":"incoming","state":"awaiting_approval","requiresApproval":true,"counterparty":"Alice","sourceServer":"folia-main","itemCount":2,"note":"enjoy","expiresAt":"2030-01-01T00:00:00Z","expiresInSeconds":900}]}
                """);
        BridgeResult<List<Receipts.InboxEntry>> gifts = client(giftTransport).inbox(alice, 10);
        check("gift inbox parses", gifts.ok() && gifts.value().size() == 1);
        check("gift state is exposed", gifts.value().get(0).awaitingApproval());
        check("gift counterparty is exposed", "Alice".equals(gifts.value().get(0).counterparty()));
        check("gift flag is exposed", gifts.value().get(0).requiresApproval());

        FakeTransport approveTransport = new FakeTransport("200",
                "{\"ok\":true,\"key\":\"GIFT-0001\",\"policy\":\"require_recipient\",\"approvedBy\":\"recipient\"}");
        BridgeResult<Receipts.Approval> approval = client(approveTransport).approve(alice, "gift0001", false);
        check("approve succeeds", approval.ok());
        check("approve reports the policy", "require_recipient".equals(approval.value().policy()));
        check("approve posts to /approve", approveTransport.lastUrl.endsWith("/bridge/approve"));
        check("approve sends the staff flag", approveTransport.lastBody.contains("\"staff\":false"));

        BridgeResult<Receipts.Approval> staffOnly = client(new FakeTransport("403",
                "{\"ok\":false,\"error\":\"staff_approval_required\",\"message\":\"Staff must approve this gift.\"}"))
                .approve(alice, "GIFT-0001", false);
        check("approval errors are surfaced", "staff_approval_required".equals(staffOnly.error()));

        FakeTransport rejectTransport = new FakeTransport("200", "{\"ok\":true,\"key\":\"GIFT-0001\"}");
        check("reject succeeds", client(rejectTransport).reject(alice, "GIFT-0001", true, "duped").ok());
        check("reject posts to /reject", rejectTransport.lastUrl.endsWith("/bridge/reject"));
        check("reject sends the reason", rejectTransport.lastBody.contains("\"reason\":\"duped\""));
        check("reject sends the staff flag", rejectTransport.lastBody.contains("\"staff\":true"));

        FakeTransport lookupTransport = new FakeTransport("200",
                "{\"ok\":true,\"uuid\":\"22222222-2222-4222-8222-222222222222\",\"name\":\"Bob\"}");
        BridgeResult<Receipts.KnownPlayer> bob = client(lookupTransport).resolvePlayer("Bob");
        check("player lookup succeeds", bob.ok() && "Bob".equals(bob.value().name()));
        check("player lookup encodes the name", lookupTransport.lastUrl.contains("players?name=Bob"));

        // --- mutual trust ----------------------------------------------------
        BridgeResult<Receipts.Send> pair = client(new FakeTransport("200", """
                {"ok":true,"key":"AB12-CD34","expiresAt":"2030-01-01T00:00:00Z","itemCount":1,"pending":1,"requiresApproval":false}
                """)).send(alice, payload, null, new PlayerRef("22222222-2222-4222-8222-222222222222", "Bob"), 60);
        check("send reports the trust flag", pair.ok() && !pair.value().requiresApproval());
        check("trusted pairs need no acceptance", pair.value().trustedPair());

        FakeTransport pendingSend = new FakeTransport("200",
                "{\"ok\":true,\"key\":\"AB12-CD34\",\"requiresApproval\":true}");
        BridgeResult<Receipts.Send> gated = client(pendingSend).send(alice, payload, null,
                new PlayerRef("22222222-2222-4222-8222-222222222222", "Bob"), null);
        check("a new pair still needs approval", gated.ok() && gated.value().requiresApproval());

        FakeTransport trustList = new FakeTransport("200", """
                {"ok":true,"trusted":[{"uuid":"22222222-2222-4222-8222-222222222222","name":"Bob","since":"2026-01-01T00:00:00Z","expiresAt":"2026-01-08T00:00:00Z"}]}
                """);
        BridgeResult<List<Receipts.TrustedPeer>> peers = client(trustList).trustedPeers(alice);
        check("trust list parses", peers.ok() && peers.value().size() == 1);
        check("trust list keeps the name", "Bob".equals(peers.value().get(0).name()));
        check("trust list uses /trust", trustList.lastUrl.contains("trust?uuid="));

        FakeTransport untrustTransport = new FakeTransport("200", "{\"ok\":true,\"removed\":true}");
        BridgeResult<Boolean> removed = client(untrustTransport).untrust(alice,
                new PlayerRef("22222222-2222-4222-8222-222222222222", "Bob"));
        check("untrust succeeds", removed.ok() && removed.value());
        check("untrust posts to /untrust", untrustTransport.lastUrl.endsWith("/bridge/untrust"));
        check("untrust names the other account", untrustTransport.lastBody.contains("otherUuid"));

        BridgeResult<Receipts.KnownPlayer> ghost = client(new FakeTransport("404",
                "{\"ok\":false,\"error\":\"not_found\",\"message\":\"unknown account\"}")).resolvePlayer("Ghost");
        check("unknown players report not_found", "not_found".equals(ghost.error()));
    }

    // ----------------------------------------------------------------- helpers

    private static BridgeClient client(BridgeTransport transport) {
        return new BridgeClient(BridgeSettings.of("https://demo.supabase.co/functions/v1/bridge", "folia-main",
                "tok_test_aaaaaaaaaaaaaaaaaaaa"), transport);
    }

    private static void section(String name) {
        System.out.println("-- " + name);
    }

    private static void check(String description, boolean condition) {
        checks++;
        if (!condition) {
            FAILURES.add(description);
            System.out.println("   FAIL  " + description);
        }
    }

    private static boolean throwsJson(String input) {
        try {
            Json.parse(input);
            return false;
        } catch (RuntimeException expected) {
            return true;
        }
    }

    private static boolean throwsRuntime(Runnable action) {
        try {
            action.run();
            return false;
        } catch (RuntimeException expected) {
            return true;
        }
    }

    /** Records the last request and replays scripted status/body pairs. */
    private static final class FakeTransport implements BridgeTransport {

        private final int[] statuses;
        private final String[] bodies;
        int calls;
        boolean throwOnCall;
        String lastUrl;
        String lastBody;
        java.util.Map<String, String> lastHeaders;

        FakeTransport(String... statusBodyPairs) {
            int pairs = statusBodyPairs.length / 2;
            statuses = new int[pairs];
            bodies = new String[pairs];
            for (int i = 0; i < pairs; i++) {
                statuses[i] = Integer.parseInt(statusBodyPairs[i * 2]);
                bodies[i] = statusBodyPairs[i * 2 + 1];
            }
        }

        @Override
        public Response execute(String method, String url, java.util.Map<String, String> headers, String body) throws Exception {
            calls++;
            lastUrl = url;
            lastBody = body;
            lastHeaders = headers;
            if (throwOnCall) {
                throw new java.io.IOException("connection refused");
            }
            int index = Math.min(calls - 1, statuses.length - 1);
            return new Response(statuses[Math.max(index, 0)], bodies[Math.max(index, 0)]);
        }
    }


}
