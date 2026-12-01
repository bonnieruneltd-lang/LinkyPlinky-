package dev.linkypinky.bridge.forge;

import dev.linkypinky.bridge.core.BridgeResult;
import dev.linkypinky.bridge.core.BridgeSettings;
import net.minecraftforge.common.ForgeConfigSpec;

import java.time.Duration;

/**
 * Server-side configuration ({@code config/itembridge-server.toml}).
 *
 * <p>Values are read on demand instead of being cached at startup so an operator
 * can edit the file, run {@code /reload}, and immediately see the effect. The
 * instance is still created per-call, which is cheap compared to a network
 * round trip.</p>
 */
public final class ForgeBridgeConfig {

    public static final ForgeConfigSpec SPEC;

    private static final ForgeConfigSpec.ConfigValue<String> ENDPOINT;
    private static final ForgeConfigSpec.ConfigValue<String> SERVER_ID;
    private static final ForgeConfigSpec.ConfigValue<String> TOKEN;
    private static final ForgeConfigSpec.BooleanValue ALLOW_INSECURE_HTTP;
    private static final ForgeConfigSpec.IntValue TIMEOUT_SECONDS;
    private static final ForgeConfigSpec.IntValue TTL_MINUTES;
    private static final ForgeConfigSpec.IntValue MENU_ROWS;
    private static final ForgeConfigSpec.IntValue MAX_STACKS;
    private static final ForgeConfigSpec.BooleanValue ALLOW_CROSS_VERSION;
    private static final ForgeConfigSpec.BooleanValue ANNOUNCE_ON_JOIN;

    static {
        ForgeConfigSpec.Builder builder = new ForgeConfigSpec.Builder();

        builder.comment("How to reach the bridge backend. Never put the Supabase service key here:")
                .comment("game servers use their own token, which only opens the transfer endpoints.")
                .push("bridge");
        ENDPOINT = builder
                .comment("Base URL of the deployed edge function, for example",
                        "https://abcd.supabase.co/functions/v1/bridge")
                .define("endpoint", "");
        SERVER_ID = builder
                .comment("Must match the server id registered with scripts/register-server.mjs")
                .define("serverId", "forge-main");
        TOKEN = builder
                .comment("Per-server token minted by scripts/register-server.mjs.",
                        "The ITEMBRIDGE_TOKEN environment variable overrides this value.")
                .define("token", "");
        ALLOW_INSECURE_HTTP = builder
                .comment("Only for local testing against a plain http endpoint.")
                .define("allowInsecureHttp", false);
        TIMEOUT_SECONDS = builder
                .comment("HTTP timeout for bridge calls.")
                .defineInRange("timeoutSeconds", 15, 3, 120);
        builder.pop();

        builder.comment("Transfer behaviour").push("transfer");
        TTL_MINUTES = builder
                .comment("Default lifetime of a claim key, in minutes.")
                .defineInRange("ttlMinutes", 10080, 5, 525600);
        MENU_ROWS = builder
                .comment("Rows in the /bridge send locker (1-6).")
                .defineInRange("menuRows", 3, 1, 6);
        MAX_STACKS = builder
                .comment("Refuse to park more than this many stacks at once.")
                .defineInRange("maxStacks", 36, 1, 54);
        ALLOW_CROSS_VERSION = builder
                .comment("Allow claiming item data recorded on a different Minecraft version.",
                        "Off by default: item data does not translate between versions.")
                .define("allowCrossVersionClaims", false);
        ANNOUNCE_ON_JOIN = builder
                .comment("Tell players how many keys are waiting when they log in.")
                .define("announceOnJoin", true);
        builder.pop();

        SPEC = builder.build();
    }

    private ForgeBridgeConfig() {
    }

    /** Returns usable settings, or a failure carrying a config message for the player. */
    public static BridgeResult<BridgeSettings> settings() {
        try {
            String token = TOKEN.get();
            String fromEnv = System.getenv("ITEMBRIDGE_TOKEN");
            if (fromEnv != null && !fromEnv.isBlank()) {
                token = fromEnv;
            }
            BridgeSettings settings = new BridgeSettings(
                    ENDPOINT.get(),
                    SERVER_ID.get(),
                    token,
                    Duration.ofSeconds(TIMEOUT_SECONDS.get()),
                    ALLOW_INSECURE_HTTP.get());
            return BridgeResult.success(settings);
        } catch (IllegalStateException notLoadedYet) {
            return BridgeResult.failure("not_configured",
                    "The bridge config has not been loaded yet - start the server once with the mod installed.");
        } catch (IllegalArgumentException invalid) {
            return BridgeResult.failure("not_configured", "Bridge config: " + invalid.getMessage());
        }
    }

    public static int ttlMinutes() {
        return safeInt(TTL_MINUTES, 10080);
    }

    public static int menuRows() {
        return Math.min(Math.max(safeInt(MENU_ROWS, 3), 1), 6);
    }

    public static int maxStacks() {
        return safeInt(MAX_STACKS, 36);
    }

    public static boolean allowCrossVersion() {
        return safeBoolean(ALLOW_CROSS_VERSION, false);
    }

    public static boolean announceOnJoin() {
        return safeBoolean(ANNOUNCE_ON_JOIN, true);
    }

    private static int safeInt(ForgeConfigSpec.IntValue value, int fallback) {
        try {
            return value.get();
        } catch (IllegalStateException notLoaded) {
            return fallback;
        }
    }

    private static boolean safeBoolean(ForgeConfigSpec.BooleanValue value, boolean fallback) {
        try {
            return value.get();
        } catch (IllegalStateException notLoaded) {
            return fallback;
        }
    }
}
