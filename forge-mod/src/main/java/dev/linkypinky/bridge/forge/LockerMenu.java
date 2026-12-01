package dev.linkypinky.bridge.forge;

import dev.linkypinky.bridge.core.PlayerRef;
import net.minecraft.network.chat.Component;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.Container;
import net.minecraft.world.SimpleContainer;
import net.minecraft.world.SimpleMenuProvider;
import net.minecraft.world.inventory.ChestMenu;
import net.minecraft.world.inventory.MenuType;
import net.minecraft.world.item.ItemStack;
import net.minecraftforge.event.entity.player.PlayerContainerEvent;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * The "put your stuff in here" chest for Forge servers.
 *
 * <p>A {@link SimpleContainer} backs a vanilla chest menu; the contents are read
 * exactly once, when that specific menu closes. Opening any other container in
 * the meantime does not trigger a transfer because the menu instance is compared
 * by identity.</p>
 */
public final class LockerMenu {

    public static final Component TITLE = Component.literal("Bridge Locker");

    private static final Map<UUID, Open> OPEN = new ConcurrentHashMap<>();

    private record Open(SimpleContainer container, int containerId, PlayerRef recipient, String note) {
    }

    private LockerMenu() {
    }

    public static void open(ServerPlayer player, int rows) {
        open(player, rows, null, null);
    }

    public static void open(ServerPlayer player, int rows, PlayerRef recipient, String note) {
        int clampedRows = Math.min(Math.max(rows, 1), 6);
        SimpleContainer container = new SimpleContainer(clampedRows * 9);
        int[] assignedId = new int[1];

        Component title = recipient == null
                ? TITLE
                : Component.literal("Gift to " + recipient.name());

        player.openMenu(new SimpleMenuProvider((id, inventory, p) -> {
            assignedId[0] = id;
            return chest(clampedRows, id, inventory, container);
        }, title));

        OPEN.put(player.getUUID(), new Open(container, assignedId[0], recipient, note));
    }

    private static ChestMenu chest(int rows, int id, net.minecraft.world.entity.player.Inventory inventory,
                                   Container container) {
        MenuType<?> type = switch (rows) {
            case 1 -> MenuType.GENERIC_9x1;
            case 2 -> MenuType.GENERIC_9x2;
            case 3 -> MenuType.GENERIC_9x3;
            case 4 -> MenuType.GENERIC_9x4;
            case 5 -> MenuType.GENERIC_9x5;
            default -> MenuType.GENERIC_9x6;
        };
        return new ChestMenu(type, id, inventory, container, rows);
    }

    /** Called from the Forge event bus when any container closes. */
    public static void handleClose(PlayerContainerEvent.Close event) {
        if (!(event.getEntity() instanceof ServerPlayer player)) {
            return;
        }
        Open open = OPEN.get(player.getUUID());
        if (open == null) {
            return;
        }
        // Identity check: only *our* chest counts, not some other container the
        // player opened afterwards.
        if (!(event.getContainer() instanceof ChestMenu menu) || menu.getContainer() != open.container()) {
            return;
        }
        OPEN.remove(player.getUUID());

        List<ItemStack> stacks = snapshot(open.container());
        open.container().clearContent();

        if (stacks.isEmpty()) {
            player.sendSystemMessage(Msg.info("Nothing to send - the locker was empty."));
            return;
        }
        if (stacks.size() > ForgeBridgeConfig.maxStacks()) {
            BridgeActions.deliver(player, stacks);
            player.sendSystemMessage(Msg.error("That is more than " + ForgeBridgeConfig.maxStacks()
                    + " stacks - nothing was sent."));
            return;
        }
        BridgeActions.send(player, stacks, open.recipient(), open.note());
    }

    private static List<ItemStack> snapshot(Container container) {
        List<ItemStack> stacks = new ArrayList<>(container.getContainerSize());
        for (int slot = 0; slot < container.getContainerSize(); slot++) {
            ItemStack stack = container.getItem(slot);
            if (!stack.isEmpty()) {
                stacks.add(stack.copy());
            }
        }
        return stacks;
    }
}
