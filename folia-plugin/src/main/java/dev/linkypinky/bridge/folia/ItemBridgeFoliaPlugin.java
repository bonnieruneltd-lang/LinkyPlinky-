package dev.linkypinky.bridge.folia;

import dev.linkypinky.bridge.core.BridgeResult;
import dev.linkypinky.bridge.core.ItemDto;
import dev.linkypinky.bridge.core.PlayerRef;
import dev.linkypinky.bridge.core.Receipts;
import dev.linkypinky.bridge.core.TransferPayload;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.java.JavaPlugin;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;

/**
 * ItemBridge for Folia (and plain Paper, which shares the same scheduler API).
 *
 * <p>Everything that touches an inventory runs on the owning player's region
 * thread; everything that touches the network runs on the async scheduler. No
 * {@code BukkitRunnable}, no {@code runTaskAsynchronously}, no global state that
 * would break Folia's regionisation.</p>
 */
public final class ItemBridgeFoliaPlugin extends JavaPlugin {

    private BridgeConfig bridgeConfig;
    private BridgeCommands commands;

    @Override
    public void onEnable() {
        saveDefaultConfig();

        bridgeConfig = new BridgeConfig(this);
        bridgeConfig.reload();

        if (bridgeConfig.ready()) {
            getLogger().info("ItemBridge ready: " + bridgeConfig.settings().describe());
        } else {
            getLogger().severe("ItemBridge is not configured yet: " + bridgeConfig.error());
            getLogger().severe("Fill in plugins/ItemBridge/config.yml, then run /bridge reload.");
        }

        commands = new BridgeCommands(this);
        var command = getCommand("bridge");
        if (command != null) {
            command.setExecutor(commands);
            command.setTabCompleter(commands);
        }

        getServer().getPluginManager().registerEvents(new MenuListener(this), this);
        getServer().getPluginManager().registerEvents(new JoinListener(this), this);
    }

    @Override
    public void onDisable() {
        // Nothing to flush: every transfer is committed to the backend before the
        // player is told about it.
    }

    public BridgeConfig bridgeConfig() {
        return bridgeConfig;
    }

    // ------------------------------------------------------------- scheduling

    /** Runs blocking bridge work off the region threads (Folia async scheduler). */
    public void runAsync(Runnable work) {
        getServer().getAsyncScheduler().runNow(this, task -> {
            try {
                work.run();
            } catch (RuntimeException error) {
                getLogger().warning("Bridge task failed: " + error);
            }
        });
    }

    /** Runs inventory work on the region thread that owns {@code player}. */
    public void runFor(Player player, Runnable work) {
        player.getScheduler().run(this, task -> work.run(), null);
    }

    // -------------------------------------------------------------- transfers

    public void sendToBridge(Player player, List<ItemStack> stacks) {
        sendToBridge(player, stacks, null, null);
    }

    public void sendToBridge(Player player, List<ItemStack> stacks, PlayerRef recipient, String note) {
        if (!ready(player)) {
            return;
        }
        if (recipient != null && recipient.uuid().equals(player.getUniqueId().toString())) {
            player.sendMessage(Messages.error("That is you - leave the target out to keep the items yours."));
            return;
        }
        List<ItemDto> items = ItemCodec.encodeAll(stacks);
        if (items.isEmpty()) {
            player.sendMessage(Messages.error("Nothing to send."));
            return;
        }

        PlayerRef owner = toRef(player);
        TransferPayload payload = TransferPayload.of(getServer().getMinecraftVersion(), dataVersion(), "folia", items);
        int count = items.size();
        boolean gift = recipient != null;

        runAsync(() -> {
            BridgeResult<Receipts.Send> result = bridgeConfig.client()
                    .send(owner, payload, note, recipient, bridgeConfig.ttlMinutes());

            runFor(player, () -> {
                if (result.failed()) {
                    // The locker was cleared when it closed, so hand the items back.
                    deliver(player, stacks);
                    player.sendMessage(Messages.error("<message>", "message", result.message()));
                    return;
                }
                Receipts.Send receipt = result.value();
                player.sendMessage(Messages.success(gift
                                ? "Parked <white><count></white> stack(s) for <white><who></white>."
                                : "Parked <white><count></white> stack(s) at the bridge.",
                        "count", String.valueOf(count),
                        "who", gift ? recipient.name() : "you"));
                player.sendMessage(Messages.key(receipt.key(), humanDuration(receipt.expiresAt())));
                if (!gift) {
                    player.sendMessage(Messages.info("Claim it on your other server with "
                            + "<white>/bridge claim <key></white>.", "key", receipt.key()));
                } else if (receipt.requiresApproval()) {
                    player.sendMessage(Messages.info("<who> has to accept it with "
                            + "<white>/bridge accept <key></white>.", "key", receipt.key(),
                            "who", recipient.name()));
                } else {
                    // The pair already trusts each other: no second approval.
                    player.sendMessage(Messages.info("<who> can claim it straight away with "
                            + "<white>/bridge claim <key></white> - you two already trust each other.",
                            "key", receipt.key(), "who", recipient.name()));
                }
            });
        });
    }

    /** Resolves a name against known bridge accounts, then opens the locker for it. */
    public void openGiftLocker(Player player, String targetName, String note) {
        if (!ready(player)) {
            return;
        }
        runAsync(() -> {
            BridgeResult<Receipts.KnownPlayer> resolved = bridgeConfig.client().resolvePlayer(targetName);
            runFor(player, () -> {
                if (resolved.failed()) {
                    player.sendMessage(Messages.error("<message>", "message", resolved.message()));
                    if ("not_found".equals(resolved.error())) {
                        player.sendMessage(Messages.info("That account has to use the bridge once "
                                + "(any server) before it can receive items."));
                    }
                    return;
                }
                Receipts.KnownPlayer target = resolved.value();
                if (target.uuid().equalsIgnoreCase(player.getUniqueId().toString())) {
                    player.sendMessage(Messages.error("That is you - use <white>/bridge send</white> instead."));
                    return;
                }
                PlayerRef recipient = new PlayerRef(target.uuid(), target.name());
                TransferMenu menu = new TransferMenu(bridgeConfig().menuSize(), player.getUniqueId(),
                        Messages.mm("<dark_gray>Gift to <white><who></white><gray> - close to park",
                                "who", recipient.name()),
                        recipient, note);
                player.openInventory(menu.getInventory());
            });
        });
    }

    public void acceptGift(Player player, String key) {
        approve(player, key, false);
    }

    public void approveGift(Player player, String key) {
        approve(player, key, true);
    }

    private void approve(Player player, String key, boolean staff) {
        if (!ready(player)) {
            return;
        }
        PlayerRef actor = toRef(player);
        runAsync(() -> {
            BridgeResult<Receipts.Approval> result = bridgeConfig.client().approve(actor, key, staff);
            runFor(player, () -> {
                if (result.failed()) {
                    player.sendMessage(Messages.error("<message>", "message", result.message()));
                    return;
                }
                Receipts.Approval approval = result.value();
                player.sendMessage(Messages.success("Approved <white><key></white> (<white><policy></white>). "
                                + "Claim it with <white>/bridge claim <key></white>.",
                        "key", approval.key() == null ? key : approval.key(),
                        "policy", approval.policy()));
            });
        });
    }

    public void rejectGift(Player player, String key, boolean staff, String reason) {
        if (!ready(player)) {
            return;
        }
        PlayerRef actor = toRef(player);
        runAsync(() -> {
            BridgeResult<Void> result = bridgeConfig.client().reject(actor, key, staff, reason);
            runFor(player, () -> player.sendMessage(result.failed()
                    ? Messages.error("<message>", "message", result.message())
                    : Messages.success("Rejected <white><key></white>; the items are gone.", "key", key)));
        });
    }

    /** Revokes the mutual trust this player has with another account. */
    public void untrust(Player player, String targetName) {
        if (!ready(player)) {
            return;
        }
        PlayerRef actor = toRef(player);
        runAsync(() -> {
            BridgeResult<Receipts.KnownPlayer> resolved = bridgeConfig.client().resolvePlayer(targetName);
            if (resolved.failed()) {
                runFor(player, () -> player.sendMessage(Messages.error("<message>", "message", resolved.message())));
                return;
            }
            Receipts.KnownPlayer other = resolved.value();
            BridgeResult<Boolean> result = bridgeConfig.client()
                    .untrust(actor, new PlayerRef(other.uuid(), other.name()));
            runFor(player, () -> player.sendMessage(result.failed()
                    ? Messages.error("<message>", "message", result.message())
                    : result.value()
                        ? Messages.success("You and <white><who></white> need approval again.", "who", other.name())
                        : Messages.info("You were not trusting <white><who></white> anyway.", "who", other.name())));
        });
    }

    public void claim(Player player, String key, boolean force) {
        if (!ready(player)) {
            return;
        }
        PlayerRef owner = toRef(player);
        boolean allowMismatch = force || bridgeConfig.allowCrossVersion();
        int localDataVersion = dataVersion();

        runAsync(() -> {
            BridgeResult<Receipts.Claim> result = bridgeConfig.client()
                    .claim(owner, key, localDataVersion, allowMismatch);

            runFor(player, () -> {
                if (result.failed()) {
                    player.sendMessage(Messages.error("<message>", "message", result.message()));
                    if ("version_mismatch".equals(result.error())) {
                        player.sendMessage(Messages.info("Retry with <white>/bridge claim <key> --force</white> "
                                + "if you accept the risk.", "key", key));
                    }
                    return;
                }

                Receipts.Claim receipt = result.value();
                TransferPayload payload = receipt.payload();
                List<ItemStack> stacks = ItemCodec.decodeAll(payload.items());
                int unreadable = payload.itemCount() - stacks.size();

                deliver(player, stacks);
                player.sendMessage(Messages.success("Claimed <white><count></white> stack(s) from <white><key></white>.",
                        "count", String.valueOf(stacks.size()), "key", String.valueOf(receipt.key())));

                if (unreadable > 0) {
                    getLogger().warning("Claim of " + receipt.key() + " could not read " + unreadable
                            + " item(s): payload data version " + payload.dataVersion()
                            + " vs this server's " + localDataVersion);
                    player.sendMessage(Messages.error("<count> stack(s) from <white><src></white> could not be read by "
                                    + "this server version and were skipped.",
                            "count", String.valueOf(unreadable), "src", String.valueOf(payload.mcVersion())));
                }
            });
        });
    }

    public void cancel(Player player, String key) {
        if (!ready(player)) {
            return;
        }
        PlayerRef owner = toRef(player);
        runAsync(() -> {
            BridgeResult<Void> result = bridgeConfig.client().cancel(owner, key);
            runFor(player, () -> {
                if (result.failed()) {
                    player.sendMessage(Messages.error("<message>", "message", result.message()));
                } else {
                    player.sendMessage(Messages.success("Cancelled <white><key></white>.", "key", key));
                }
            });
        });
    }

    /** Puts stacks into the player's inventory, dropping whatever does not fit. */
    public void deliver(Player player, List<ItemStack> stacks) {
        for (ItemStack stack : stacks) {
            if (stack == null || stack.getType().isAir()) {
                continue;
            }
            Map<Integer, ItemStack> leftover = player.getInventory().addItem(stack);
            for (ItemStack spill : leftover.values()) {
                player.getWorld().dropItemNaturally(player.getLocation(), spill);
            }
        }
    }

    // ---------------------------------------------------------------- helpers

    public PlayerRef toRef(Player player) {
        return new PlayerRef(player.getUniqueId().toString(), player.getName());
    }

    @SuppressWarnings("deprecation")
    public int dataVersion() {
        try {
            return getServer().getUnsafe().getDataVersion();
        } catch (Throwable unavailable) {
            return 0;
        }
    }

    public boolean ready(Player player) {
        if (bridgeConfig.ready()) {
            return true;
        }
        player.sendMessage(Messages.error("The bridge is not configured on this server. "
                + "Ask an admin to check <white>plugins/ItemBridge/config.yml</white>."));
        return false;
    }

    public static String humanDuration(Instant expiresAt) {
        if (expiresAt == null) {
            return "a while";
        }
        Duration left = Duration.between(Instant.now(), expiresAt);
        if (left.isNegative()) {
            return "expired";
        }
        long days = left.toDays();
        long hours = left.toHours() % 24;
        long minutes = left.toMinutes() % 60;
        if (days > 0) {
            return days + "d " + hours + "h";
        }
        if (hours > 0) {
            return hours + "h " + minutes + "m";
        }
        return Math.max(minutes, 1) + "m";
    }
}
