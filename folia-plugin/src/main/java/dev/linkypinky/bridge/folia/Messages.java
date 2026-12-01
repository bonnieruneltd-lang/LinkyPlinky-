package dev.linkypinky.bridge.folia;

import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.minimessage.MiniMessage;
import net.kyori.adventure.text.minimessage.tag.resolver.Placeholder;
import net.kyori.adventure.text.minimessage.tag.resolver.TagResolver;

/** Message helpers so every line of player-facing text lives in one place. */
public final class Messages {

    private static final MiniMessage MINI = MiniMessage.miniMessage();

    private Messages() {
    }

    public static Component mm(String template, String... placeholders) {
        if (placeholders.length == 0) {
            return MINI.deserialize(template);
        }
        TagResolver.Builder builder = TagResolver.builder();
        for (int i = 0; i + 1 < placeholders.length; i += 2) {
            builder.resolver(Placeholder.unparsed(placeholders[i], placeholders[i + 1]));
        }
        return MINI.deserialize(template, builder.build());
    }

    public static final String PREFIX = "<gradient:#5bc0de:#9b59b6><bold>Bridge</bold></gradient> <dark_gray>»</dark_gray> ";

    public static Component info(String template, String... placeholders) {
        return mm(PREFIX + "<gray>" + template, placeholders);
    }

    public static Component success(String template, String... placeholders) {
        return mm(PREFIX + "<green>" + template, placeholders);
    }

    public static Component error(String template, String... placeholders) {
        return mm(PREFIX + "<red>" + template, placeholders);
    }

    public static Component key(String key, String expiresIn) {
        return mm(PREFIX + "<gray>Your key is <click:copy_to_clipboard:'<key>'>"
                        + "<hover:show_text:'Click to copy'><gold><bold><key></bold></gold></hover></click>"
                        + " <dark_gray>(<gray>click to copy<dark_gray>)</dark_gray></dark_gray> "
                        + "<gray>· expires in <white><expires></white>",
                "key", key, "expires", expiresIn);
    }
}
