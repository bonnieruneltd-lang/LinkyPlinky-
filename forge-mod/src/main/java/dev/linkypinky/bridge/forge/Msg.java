package dev.linkypinky.bridge.forge;

import net.minecraft.ChatFormatting;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.MutableComponent;

/** Player-facing text, kept in one place so both loaders read the same. */
public final class Msg {

    private Msg() {
    }

    private static MutableComponent prefix() {
        return Component.literal("Bridge ").withStyle(ChatFormatting.AQUA, ChatFormatting.BOLD)
                .append(Component.literal("» ").withStyle(ChatFormatting.DARK_GRAY));
    }

    public static Component info(String text) {
        return prefix().append(Component.literal(text).withStyle(ChatFormatting.GRAY));
    }

    public static Component success(String text) {
        return prefix().append(Component.literal(text).withStyle(ChatFormatting.GREEN));
    }

    public static Component error(String text) {
        return prefix().append(Component.literal(text).withStyle(ChatFormatting.RED));
    }

    public static Component key(String key, String expires) {
        return prefix()
                .append(Component.literal("Your key is ").withStyle(ChatFormatting.GRAY))
                .append(Component.literal(key).withStyle(ChatFormatting.GOLD, ChatFormatting.BOLD))
                .append(Component.literal(" · expires in " + expires).withStyle(ChatFormatting.GRAY));
    }
}
