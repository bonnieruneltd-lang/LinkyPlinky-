package dev.linkypinky.bridge.folia;

import dev.linkypinky.bridge.core.BridgeResult;
import dev.linkypinky.bridge.core.Receipts;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;

import java.util.List;

/** Nudges players who still have keys waiting from a previous session. */
public final class JoinListener implements Listener {

    private final ItemBridgeFoliaPlugin plugin;

    public JoinListener(ItemBridgeFoliaPlugin plugin) {
        this.plugin = plugin;
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onJoin(PlayerJoinEvent event) {
        if (!plugin.bridgeConfig().joinNotifications() || !plugin.bridgeConfig().ready()) {
            return;
        }
        Player player = event.getPlayer();

        plugin.runAsync(() -> {
            BridgeResult<List<Receipts.InboxEntry>> result =
                    plugin.bridgeConfig().client().inbox(plugin.toRef(player), 5);
            if (result.failed() || result.value().isEmpty()) {
                return;
            }
            List<Receipts.InboxEntry> entries = result.value();
            plugin.runFor(player, () -> player.sendMessage(Messages.info(
                    "You have <white><n></white> key(s) waiting - <white>/bridge list</white>",
                    "n", String.valueOf(entries.size()))));
        });
    }
}
