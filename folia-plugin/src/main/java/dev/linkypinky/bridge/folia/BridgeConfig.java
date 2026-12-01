package dev.linkypinky.bridge.folia;

import dev.linkypinky.bridge.core.BridgeClient;
import dev.linkypinky.bridge.core.BridgeSettings;
import org.bukkit.configuration.file.FileConfiguration;
import org.bukkit.plugin.java.JavaPlugin;

import java.time.Duration;

/**
 * Thin, validated view over {@code config.yml}.
 *
 * <p>Validation happens here rather than in {@code onEnable} so that a typo
 * disables the feature with a readable message instead of killing the plugin.</p>
 */
public final class BridgeConfig {

    private final JavaPlugin plugin;

    private volatile BridgeSettings settings;
    private volatile BridgeClient client;
    private volatile String error;

    private volatile int ttlMinutes = 10080;
    private volatile int menuRows = 3;
    private volatile int maxStacks = 36;
    private volatile boolean allowCrossVersion = false;
    private volatile boolean joinNotifications = true;
    private volatile String requiredPermission = "itembridge.use";

    public BridgeConfig(JavaPlugin plugin) {
        this.plugin = plugin;
    }

    public void reload() {
        plugin.reloadConfig();
        FileConfiguration config = plugin.getConfig();

        ttlMinutes = Math.max(5, config.getInt("transfer.ttl-minutes", 10080));
        menuRows = Math.min(Math.max(config.getInt("transfer.menu-rows", 3), 1), 6);
        maxStacks = Math.min(Math.max(config.getInt("transfer.max-stacks", menuRows * 9), 1), 54);
        allowCrossVersion = config.getBoolean("transfer.allow-cross-version-claims", false);
        joinNotifications = config.getBoolean("notifications.on-join", true);
        requiredPermission = config.getString("requires-permission", "itembridge.use");

        String endpoint = config.getString("bridge.endpoint", "");
        String serverId = config.getString("bridge.server-id", "");
        String token = config.getString("bridge.token", "");
        String env = System.getenv("ITEMBRIDGE_TOKEN");
        if (env != null && !env.isBlank()) {
            token = env;
        }
        boolean insecure = config.getBoolean("bridge.allow-insecure-http", false);
        int timeoutSeconds = Math.max(3, config.getInt("bridge.timeout-seconds", 15));

        try {
            BridgeSettings built = new BridgeSettings(endpoint, serverId, token,
                    Duration.ofSeconds(timeoutSeconds), insecure);
            this.settings = built;
            this.client = new BridgeClient(built);
            this.error = null;
        } catch (IllegalArgumentException invalid) {
            this.settings = null;
            this.client = null;
            this.error = invalid.getMessage();
        }
    }

    public BridgeClient client() {
        return client;
    }

    public BridgeSettings settings() {
        return settings;
    }

    /** {@code null} when the configuration is usable. */
    public String error() {
        return error;
    }

    public boolean ready() {
        return client != null;
    }

    public int ttlMinutes() {
        return ttlMinutes;
    }

    public int menuRows() {
        return menuRows;
    }

    public int menuSize() {
        return menuRows * 9;
    }

    public int maxStacks() {
        return maxStacks;
    }

    public boolean allowCrossVersion() {
        return allowCrossVersion;
    }

    public boolean joinNotifications() {
        return joinNotifications;
    }

    public String requiredPermission() {
        return requiredPermission;
    }
}
