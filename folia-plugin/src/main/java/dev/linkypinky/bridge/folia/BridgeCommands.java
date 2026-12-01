package dev.linkypinky.bridge.folia;

import dev.linkypinky.bridge.core.BridgeResult;
import dev.linkypinky.bridge.core.Receipts;
import org.bukkit.command.Command;
import org.bukkit.command.CommandExecutor;
import org.bukkit.command.CommandSender;
import org.bukkit.command.TabCompleter;
import org.bukkit.entity.Player;
import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/** {@code /bridge send|claim|list|cancel|status|reload}. */
public final class BridgeCommands implements CommandExecutor, TabCompleter {

    private static final List<String> PLAYER_SUBCOMMANDS =
            List.of("send", "gift", "claim", "accept", "list", "cancel", "untrust", "status", "help");
    private static final List<String> ADMIN_SUBCOMMANDS =
            List.of("send", "gift", "claim", "accept", "list", "cancel", "untrust", "approve", "reject", "status", "reload", "help");

    private final ItemBridgeFoliaPlugin plugin;

    public BridgeCommands(ItemBridgeFoliaPlugin plugin) {
        this.plugin = plugin;
    }

    @Override
    public boolean onCommand(@NotNull CommandSender sender, @NotNull Command command,
                             @NotNull String label, @NotNull String[] args) {
        if (args.length == 0) {
            help(sender);
            return true;
        }

        String sub = args[0].toLowerCase(Locale.ROOT);

        if (sub.equals("reload")) {
            if (!requireAdmin(sender)) {
                return true;
            }
            plugin.bridgeConfig().reload();
            if (plugin.bridgeConfig().ready()) {
                sender.sendMessage(Messages.success("Reloaded: <white><where></white>",
                        "where", plugin.bridgeConfig().settings().describe()));
            } else {
                sender.sendMessage(Messages.error("Reloaded, but the configuration is invalid: <white><why></white>",
                        "why", String.valueOf(plugin.bridgeConfig().error())));
            }
            return true;
        }

        if (sub.equals("status")) {
            if (!requireAdmin(sender)) {
                return true;
            }
            status(sender);
            return true;
        }

        if (sub.equals("help")) {
            help(sender);
            return true;
        }

        if (!(sender instanceof Player player)) {
            sender.sendMessage(Messages.error("That subcommand has to be run by a player."));
            return true;
        }

        String required = plugin.bridgeConfig().requiredPermission();
        if (required != null && !required.isBlank() && !sender.hasPermission(required)) {
            sender.sendMessage(Messages.error("You do not have permission to use the bridge."));
            return true;
        }

        switch (sub) {
            case "send" -> openLocker(player);
            case "gift" -> {
                if (args.length < 2) {
                    player.sendMessage(Messages.error("Usage: <white>/bridge gift <player> [note]</white>"));
                    return true;
                }
                String note = args.length > 2 ? String.join(" ", java.util.Arrays.copyOfRange(args, 2, args.length)) : null;
                plugin.openGiftLocker(player, args[1], note);
            }
            case "accept" -> {
                if (args.length < 2) {
                    player.sendMessage(Messages.error("Usage: <white>/bridge accept <key></white>"));
                    return true;
                }
                plugin.acceptGift(player, args[1]);
            }
            case "approve" -> {
                if (!requireAdmin(sender)) {
                    return true;
                }
                if (args.length < 2) {
                    player.sendMessage(Messages.error("Usage: <white>/bridge approve <key></white>"));
                    return true;
                }
                plugin.approveGift(player, args[1]);
            }
            case "untrust" -> {
                if (args.length < 2) {
                    player.sendMessage(Messages.error("Usage: <white>/bridge untrust <player></white>"));
                    return true;
                }
                plugin.untrust(player, args[1]);
            }
            case "reject" -> {
                if (args.length < 2) {
                    player.sendMessage(Messages.error("Usage: <white>/bridge reject <key> [reason]</white>"));
                    return true;
                }
                boolean staff = sender.hasPermission("itembridge.admin");
                String reason = args.length > 2 ? String.join(" ", java.util.Arrays.copyOfRange(args, 2, args.length)) : null;
                plugin.rejectGift(player, args[1], staff, reason);
            }
            case "claim" -> {
                if (args.length < 2) {
                    player.sendMessage(Messages.error("Usage: <white>/bridge claim <key></white>"));
                    return true;
                }
                boolean force = false;
                for (int i = 2; i < args.length; i++) {
                    if (args[i].equalsIgnoreCase("--force") || args[i].equalsIgnoreCase("force")) {
                        force = true;
                    }
                }
                plugin.claim(player, args[1], force);
            }
            case "list" -> list(player);
            case "cancel" -> {
                if (args.length < 2) {
                    player.sendMessage(Messages.error("Usage: <white>/bridge cancel <key></white>"));
                    return true;
                }
                plugin.cancel(player, args[1]);
            }
            default -> help(sender);
        }
        return true;
    }

    private void openLocker(Player player) {
        if (!plugin.ready(player)) {
            return;
        }
        plugin.runFor(player, () -> {
            TransferMenu menu = new TransferMenu(plugin.bridgeConfig().menuSize(), player.getUniqueId(),
                    Messages.mm("<dark_gray>Bridge Locker <gray>- put items in, close to send"));
            player.openInventory(menu.getInventory());
        });
    }

    private boolean requireAdmin(CommandSender sender) {
        if (!sender.hasPermission("itembridge.admin")) {
            sender.sendMessage(Messages.error("You need <white>itembridge.admin</white> for that."));
            return false;
        }
        return true;
    }

    private void list(Player player) {
        if (!plugin.ready(player)) {
            return;
        }
        plugin.runAsync(() -> {
            BridgeResult<List<Receipts.InboxEntry>> result =
                    plugin.bridgeConfig().client().inbox(plugin.toRef(player), 10);
            plugin.runFor(player, () -> {
                if (result.failed()) {
                    player.sendMessage(Messages.error("<message>", "message", result.message()));
                    return;
                }
                List<Receipts.InboxEntry> entries = result.value();
                if (entries.isEmpty()) {
                    player.sendMessage(Messages.info("You have no keys waiting."));
                    return;
                }
                player.sendMessage(Messages.info("You have <white><n></white> key(s):",
                        "n", String.valueOf(entries.size())));
                for (Receipts.InboxEntry entry : entries) {
                    player.sendMessage(Messages.mm(
                            "<dark_gray> - <gold><key></gold> <gray><dir></gray> <dark_gray>|</dark_gray> "
                                    + "<white><count></white> stack(s) <dark_gray>|</dark_gray> "
                                    + "<gray><who></gray> <dark_gray>|</dark_gray> "
                                    + "<state> <dark_gray>|</dark_gray> "
                                    + "<gray>expires in <white><ttl></white></gray>",
                            "key", entry.key(),
                            "dir", entry.direction(),
                            "count", String.valueOf(entry.itemCount()),
                            "who", entry.counterparty(),
                            "state", entry.awaitingApproval() ? "needs approval" : entry.state(),
                            "ttl", ItemBridgeFoliaPlugin.humanDuration(entry.expiresAt())));
                }
                if (entries.stream().anyMatch(Receipts.InboxEntry::awaitingApproval)) {
                    player.sendMessage(Messages.info("Accept a gift with <white>/bridge accept <key></white>."));
                }
            });
        });
    }

    private void status(CommandSender sender) {
        if (!plugin.bridgeConfig().ready()) {
            sender.sendMessage(Messages.error("Bridge disabled: <white><why></white>",
                    "why", String.valueOf(plugin.bridgeConfig().error())));
            return;
        }
        sender.sendMessage(Messages.info("Server <white><id></white> -> <white><url></white>",
                "id", plugin.bridgeConfig().settings().serverId(),
                "url", plugin.bridgeConfig().settings().endpoint()));
        plugin.runAsync(() -> {
            BridgeResult<java.util.Map<String, Object>> health = plugin.bridgeConfig().client().health();
            String text = health.ok() ? String.valueOf(health.value().get("stats")) : health.message();
            sender.sendMessage(Messages.info("Backend: <white><text></white>", "text", text));
        });
    }

    private void help(CommandSender sender) {
        boolean admin = sender.hasPermission("itembridge.admin");
        sender.sendMessage(Messages.mm("<gradient:#5bc0de:#9b59b6><bold>ItemBridge</bold></gradient> "
                + "<gray>move items between your servers"));
        sender.sendMessage(Messages.mm("<dark_gray> /bridge send <gray>- open the transfer locker"));
        sender.sendMessage(Messages.mm("<dark_gray> /bridge gift <player> [note] <gray>- send items to another account"));
        sender.sendMessage(Messages.mm("<dark_gray> /bridge claim <key> <gray>- redeem a key on this server"));
        sender.sendMessage(Messages.mm("<dark_gray> /bridge accept <key> <gray>- accept a gift addressed to you"));
        sender.sendMessage(Messages.mm("<dark_gray> /bridge list <gray>- keys waiting for you"));
        sender.sendMessage(Messages.mm("<dark_gray> /bridge cancel <key> <gray>- throw a key away"));
        sender.sendMessage(Messages.mm("<dark_gray> /bridge reject <key> [reason] <gray>- refuse a gift"));
        sender.sendMessage(Messages.mm("<dark_gray> /bridge untrust <player> <gray>- require approval again"));
        if (admin) {
            sender.sendMessage(Messages.mm("<dark_gray> /bridge approve <key> <gray>- staff approval for a gift"));
            sender.sendMessage(Messages.mm("<dark_gray> /bridge status <gray>- backend health"));
            sender.sendMessage(Messages.mm("<dark_gray> /bridge reload <gray>- reload config.yml"));
        }
        sender.sendMessage(Messages.mm("<dark_gray> Keys look like <gold>ABCD-1234</gold>, are bound to "
                + "your account and expire after a while."));
    }

    @Override
    public @Nullable List<String> onTabComplete(@NotNull CommandSender sender, @NotNull Command command,
                                                @NotNull String alias, @NotNull String[] args) {
        if (args.length == 1) {
            List<String> options = sender.hasPermission("itembridge.admin") ? ADMIN_SUBCOMMANDS : PLAYER_SUBCOMMANDS;
            List<String> matches = new ArrayList<>();
            for (String option : options) {
                if (option.startsWith(args[0].toLowerCase(Locale.ROOT))) {
                    matches.add(option);
                }
            }
            return matches;
        }
        if (args.length == 3 && args[0].equalsIgnoreCase("claim")) {
            return List.of("--force");
        }
        return List.of();
    }
}

