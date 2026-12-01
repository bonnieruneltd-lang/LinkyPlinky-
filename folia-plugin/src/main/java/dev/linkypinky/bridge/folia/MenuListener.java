package dev.linkypinky.bridge.folia;

import dev.linkypinky.bridge.core.BridgeResult;
import dev.linkypinky.bridge.core.ItemDto;
import dev.linkypinky.bridge.core.PlayerRef;
import dev.linkypinky.bridge.core.Receipts;
import dev.linkypinky.bridge.core.TransferPayload;
import org.bukkit.Server;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.InventoryCloseEvent;
import org.bukkit.inventory.ItemStack;

import java.util.List;

/**
 * Turns a closed {@link TransferMenu} into a transfer.
 *
 * <p>Folia note: {@code InventoryCloseEvent} is delivered on the owning
 * player's region thread, so reading the contents here is safe. The blocking
 * HTTP call is handed to the async scheduler and the result is delivered back
 * through the player's entity scheduler.</p>
 */
public final class MenuListener implements Listener {

    private final ItemBridgeFoliaPlugin plugin;

    public MenuListener(ItemBridgeFoliaPlugin plugin) {
        this.plugin = plugin;
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onClose(InventoryCloseEvent event) {
        if (!(event.getInventory().getHolder(false) instanceof TransferMenu menu)) {
            return;
        }
        if (!(event.getPlayer() instanceof Player player)) {
            return;
        }
        if (!player.getUniqueId().equals(menu.owner())) {
            return;
        }
        if (!plugin.isEnabled()) {
            // Server is shutting down; leave the contents alone rather than
            // firing a transfer we might not be able to complete.
            return;
        }

        List<ItemStack> stacks = menu.snapshot();
        menu.clear();

        if (stacks.isEmpty()) {
            player.sendMessage(Messages.info("Nothing to send - the locker was empty."));
            return;
        }
        if (stacks.size() > plugin.bridgeConfig().maxStacks()) {
            // Cannot happen through the GUI, but a resource pack or plugin could
            // try to oversize the inventory. Refund rather than silently drop.
            plugin.deliver(player, stacks);
            player.sendMessage(Messages.error("That is more than <white><max></white> stacks - nothing was sent.",
                    "max", String.valueOf(plugin.bridgeConfig().maxStacks())));
            return;
        }

        plugin.sendToBridge(player, stacks, menu.recipient(), menu.note());
    }
}
