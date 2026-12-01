package dev.linkypinky.bridge.folia;

import dev.linkypinky.bridge.core.ItemDto;
import org.bukkit.Material;
import org.bukkit.inventory.ItemStack;

import java.util.ArrayList;
import java.util.Base64;
import java.util.List;

/**
 * Converts Bukkit stacks to and from the bridge wire format.
 *
 * <p>Paper's {@code serializeAsBytes} is the same NBT encoding the Forge mod
 * produces on the other side, which is what makes a round trip lossless when
 * both servers run the same Minecraft version.</p>
 */
public final class ItemCodec {

    private ItemCodec() {
    }

    public static ItemDto encode(ItemStack stack, int slot) {
        if (stack == null || stack.getType() == Material.AIR) {
            return null;
        }
        byte[] bytes = stack.serializeAsBytes();
        return new ItemDto(
                stack.getType().getKey().toString(),
                Math.min(Math.max(stack.getAmount(), 1), 255),
                Base64.getEncoder().encodeToString(bytes),
                slot);
    }

    public static List<ItemDto> encodeAll(List<ItemStack> stacks) {
        List<ItemDto> encoded = new ArrayList<>(stacks.size());
        for (int slot = 0; slot < stacks.size(); slot++) {
            ItemDto dto = encode(stacks.get(slot), slot);
            if (dto != null) {
                encoded.add(dto);
            }
        }
        return encoded;
    }

    /** Returns {@code null} when the item data cannot be read by this server. */
    public static ItemStack decode(ItemDto dto) {
        if (dto == null || dto.nbt() == null || dto.nbt().isEmpty()) {
            Material material = Material.matchMaterial(dto == null ? "" : dto.id());
            if (material == null || material.isAir()) {
                return null;
            }
            return new ItemStack(material, Math.min(Math.max(dto.count(), 1), material.getMaxStackSize()));
        }
        try {
            ItemStack stack = ItemStack.deserializeBytes(Base64.getDecoder().decode(dto.nbt()));
            if (stack.getType() == Material.AIR) {
                return null;
            }
            stack.setAmount(Math.min(Math.max(dto.count(), 1), 255));
            return stack;
        } catch (RuntimeException unreadable) {
            return null;
        }
    }

    public static List<ItemStack> decodeAll(List<ItemDto> items) {
        List<ItemStack> stacks = new ArrayList<>(items.size());
        for (ItemDto dto : items) {
            ItemStack stack = decode(dto);
            if (stack != null) {
                stacks.add(stack);
            }
        }
        return stacks;
    }
}
