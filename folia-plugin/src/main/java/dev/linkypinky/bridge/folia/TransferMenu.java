package dev.linkypinky.bridge.folia;

import net.kyori.adventure.text.Component;
import org.bukkit.Bukkit;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemStack;
import org.jetbrains.annotations.NotNull;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * The "put your stuff in here" chest.
 *
 * <p>Items are only read when the inventory closes, which keeps the transfer
 * atomic from the player's point of view: either the menu closes and one key is
 * minted, or the items stay where they are.</p>
 */
public final class TransferMenu implements InventoryHolder {

    private final Inventory inventory;
    private final UUID owner;

    public TransferMenu(int size, UUID owner, Component title) {
        this.owner = owner;
        this.inventory = Bukkit.createInventory(this, size, title);
    }

    @Override
    public @NotNull Inventory getInventory() {
        return inventory;
    }

    public UUID owner() {
        return owner;
    }

    /** Non-empty stacks currently in the menu. */
    public List<ItemStack> snapshot() {
        List<ItemStack> stacks = new ArrayList<>();
        for (ItemStack stack : inventory.getContents()) {
            if (stack != null && !stack.getType().isAir()) {
                stacks.add(stack.clone());
            }
        }
        return stacks;
    }

    /** Empties the menu so nothing can be duplicated after the fact. */
    public void clear() {
        inventory.clear();
    }
}
