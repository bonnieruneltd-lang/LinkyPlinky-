package dev.linkypinky.bridge.forge;

import com.mojang.serialization.DynamicOps;
import dev.linkypinky.bridge.core.ItemDto;
import net.minecraft.core.RegistryAccess;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.nbt.NbtIo;
import net.minecraft.nbt.NbtOps;
import net.minecraft.nbt.Tag;
import net.minecraft.resources.RegistryOps;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.world.item.ItemStack;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;

/**
 * ItemStack &lt;-&gt; wire format.
 *
 * <p>Uses {@code ItemStack.CODEC} with registry-aware NBT ops and the same
 * {@link NbtIo} binary encoding that Paper's {@code ItemStack#serializeAsBytes}
 * produces, so a stack parked on the Folia server is byte-identical to one
 * parked here &mdash; as long as both run the same Minecraft version.</p>
 */
public final class ForgeItemCodec {

    private ForgeItemCodec() {
    }

    private static DynamicOps<Tag> ops(RegistryAccess registries) {
        return RegistryOps.create(NbtOps.INSTANCE, registries);
    }

    public static ItemDto encode(ItemStack stack, RegistryAccess registries, int slot) {
        if (stack == null || stack.isEmpty()) {
            return null;
        }
        Tag encoded = ItemStack.CODEC.encodeStart(ops(registries), stack).result().orElse(null);
        if (!(encoded instanceof CompoundTag tag)) {
            return null;
        }
        try (ByteArrayOutputStream buffer = new ByteArrayOutputStream();
             DataOutputStream out = new DataOutputStream(buffer)) {
            NbtIo.write(tag, out);
            String base64 = Base64.getEncoder().encodeToString(buffer.toByteArray());
            return new ItemDto(BuiltInRegistries.ITEM.getKey(stack.getItem()).toString(),
                    stack.getCount(), base64, slot);
        } catch (IOException | RuntimeException unreadable) {
            return null;
        }
    }

    public static List<ItemDto> encodeAll(List<ItemStack> stacks, RegistryAccess registries) {
        List<ItemDto> items = new ArrayList<>(stacks.size());
        for (int slot = 0; slot < stacks.size(); slot++) {
            ItemDto dto = encode(stacks.get(slot), registries, slot);
            if (dto != null) {
                items.add(dto);
            }
        }
        return items;
    }

    /** Returns {@link ItemStack#EMPTY} when the data cannot be read here. */
    public static ItemStack decode(ItemDto dto, RegistryAccess registries) {
        if (dto == null) {
            return ItemStack.EMPTY;
        }
        if (dto.nbt() == null || dto.nbt().isEmpty()) {
            ResourceLocation id = ResourceLocation.tryParse(dto.id());
            if (id == null || !BuiltInRegistries.ITEM.containsKey(id)) {
                return ItemStack.EMPTY;
            }
            ItemStack stack = new ItemStack(BuiltInRegistries.ITEM.get(id));
            stack.setCount(dto.count());
            return stack;
        }
        try {
            byte[] raw = Base64.getDecoder().decode(dto.nbt());
            CompoundTag tag = NbtIo.read(new DataInputStream(new ByteArrayInputStream(raw)));
            if (tag == null) {
                return ItemStack.EMPTY;
            }
            return ItemStack.CODEC.parse(ops(registries), tag).result().orElse(ItemStack.EMPTY);
        } catch (IOException | RuntimeException unreadable) {
            return ItemStack.EMPTY;
        }
    }

    public static List<ItemStack> decodeAll(List<ItemDto> items, RegistryAccess registries) {
        List<ItemStack> stacks = new ArrayList<>(items.size());
        for (ItemDto dto : items) {
            ItemStack stack = decode(dto, registries);
            if (!stack.isEmpty()) {
                stacks.add(stack);
            }
        }
        return stacks;
    }
}
