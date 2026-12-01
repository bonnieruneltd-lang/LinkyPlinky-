package dev.linkypinky.bridge.forge;

import dev.linkypinky.bridge.core.BridgeResult;
import dev.linkypinky.bridge.core.BridgeSettings;
import dev.linkypinky.bridge.core.ItemDto;
import dev.linkypinky.bridge.core.PlayerRef;
import dev.linkypinky.bridge.core.Receipts;
import dev.linkypinky.bridge.core.TransferPayload;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.item.ItemStack;

import java.time.Duration;
import java.time.Instant;
import java.util.List;

/**
 * The actual transfer operations, shared by the command and the locker menu.
 *
 * <p>Threading contract: encode/decode and inventory writes happen on the server
 * thread; only the blocking HTTP call runs on {@link BridgeService}'s pool.</p>
 */
public final class BridgeActions {

    private BridgeActions() {
    }

    public static PlayerRef ref(ServerPlayer player) {
        return new PlayerRef(player.getUUID().toString(), player.getGameProfile().getName());
    }

    public static int dataVersion(ServerPlayer player) {
        try {
            // 1.21.1: SharedConstants -> WorldVersion -> DataVersion
            return net.minecraft.SharedConstants.getCurrentVersion().getDataVersion().getVersion();
        } catch (RuntimeException unavailable) {
            return 0;
        }
    }

    public static void send(ServerPlayer player, List<ItemStack> stacks) {
        BridgeResult<BridgeSettings> settings = ForgeBridgeConfig.settings();
        if (settings.failed()) {
            player.sendSystemMessage(Msg.error(settings.message()));
            return;
        }

        List<ItemDto> items = ForgeItemCodec.encodeAll(stacks, player.server.registryAccess());
        if (items.isEmpty()) {
            deliver(player, stacks);
            player.sendSystemMessage(Msg.error("Nothing to send."));
            return;
        }

        PlayerRef owner = ref(player);
        TransferPayload payload = TransferPayload.of(player.server.getServerVersion(), dataVersion(player), "forge", items);
        int count = items.size();

        ItemBridgeForge.service().submit(() -> {
            BridgeResult<Receipts.Send> result = ItemBridgeForge.service()
                    .client(settings.value())
                    .send(owner, payload, null, null, ForgeBridgeConfig.ttlMinutes());

            player.server.execute(() -> {
                if (result.failed()) {
                    if (player.hasDisconnected()) {
                        ItemBridgeForge.LOGGER.error("Could not park {} stacks for {}, items were not refunded: {}",
                                count, owner.name(), result.message());
                        return;
                    }
                    deliver(player, stacks);
                    player.sendSystemMessage(Msg.error(result.message()));
                    return;
                }
                Receipts.Send receipt = result.value();
                player.sendSystemMessage(Msg.success("Parked " + count + " stack(s) at the bridge."));
                player.sendSystemMessage(Msg.key(receipt.key(), humanDuration(receipt.expiresAt())));
                player.sendSystemMessage(Msg.info("Claim it on your other server with /bridge claim " + receipt.key()));
            });
        });
    }

    public static void claim(ServerPlayer player, String key, boolean force) {
        BridgeResult<BridgeSettings> settings = ForgeBridgeConfig.settings();
        if (settings.failed()) {
            player.sendSystemMessage(Msg.error(settings.message()));
            return;
        }

        PlayerRef owner = ref(player);
        boolean allowMismatch = force || ForgeBridgeConfig.allowCrossVersion();
        int localDataVersion = dataVersion(player);

        ItemBridgeForge.service().submit(() -> {
            BridgeResult<Receipts.Claim> result = ItemBridgeForge.service()
                    .client(settings.value())
                    .claim(owner, key, localDataVersion, allowMismatch);

            player.server.execute(() -> {
                if (result.failed()) {
                    player.sendSystemMessage(Msg.error(result.message()));
                    if ("version_mismatch".equals(result.error())) {
                        player.sendSystemMessage(Msg.info("Retry with /bridge claim " + key
                                + " --force if you accept the risk."));
                    }
                    return;
                }

                Receipts.Claim receipt = result.value();
                TransferPayload payload = receipt.payload();
                List<ItemStack> stacks = ForgeItemCodec.decodeAll(payload.items(), player.server.registryAccess());
                int unreadable = payload.itemCount() - stacks.size();

                deliver(player, stacks);
                player.sendSystemMessage(Msg.success("Claimed " + stacks.size() + " stack(s) from " + receipt.key() + "."));

                if (unreadable > 0) {
                    ItemBridgeForge.LOGGER.warn("Claim {} could not read {} item(s): payload data version {} vs local {}",
                            receipt.key(), unreadable, payload.dataVersion(), localDataVersion);
                    player.sendSystemMessage(Msg.error(unreadable + " stack(s) from "
                            + payload.mcVersion() + " could not be read by this server version and were skipped."));
                }
            });
        });
    }

    public static void cancel(ServerPlayer player, String key) {
        BridgeResult<BridgeSettings> settings = ForgeBridgeConfig.settings();
        if (settings.failed()) {
            player.sendSystemMessage(Msg.error(settings.message()));
            return;
        }
        PlayerRef owner = ref(player);
        ItemBridgeForge.service().submit(() -> {
            BridgeResult<Void> result = ItemBridgeForge.service().client(settings.value()).cancel(owner, key);
            player.server.execute(() -> player.sendSystemMessage(result.failed()
                    ? Msg.error(result.message())
                    : Msg.success("Cancelled " + key + ".")));
        });
    }

    public static void list(ServerPlayer player) {
        BridgeResult<BridgeSettings> settings = ForgeBridgeConfig.settings();
        if (settings.failed()) {
            player.sendSystemMessage(Msg.error(settings.message()));
            return;
        }
        PlayerRef owner = ref(player);
        ItemBridgeForge.service().submit(() -> {
            BridgeResult<List<Receipts.InboxEntry>> result = ItemBridgeForge.service()
                    .client(settings.value()).inbox(owner, 10);
            player.server.execute(() -> {
                if (result.failed()) {
                    player.sendSystemMessage(Msg.error(result.message()));
                    return;
                }
                List<Receipts.InboxEntry> entries = result.value();
                if (entries.isEmpty()) {
                    player.sendSystemMessage(Msg.info("You have no keys waiting."));
                    return;
                }
                player.sendSystemMessage(Msg.info("You have " + entries.size() + " key(s):"));
                for (Receipts.InboxEntry entry : entries) {
                    player.sendSystemMessage(Msg.info(" - " + entry.key() + " " + entry.direction() + " | "
                            + entry.itemCount() + " stack(s) | expires in "
                            + humanDuration(entry.expiresAt())));
                }
            });
        });
    }

    public static void status(ServerPlayer player) {
        BridgeResult<BridgeSettings> settings = ForgeBridgeConfig.settings();
        if (settings.failed()) {
            player.sendSystemMessage(Msg.error(settings.message()));
            return;
        }
        player.sendSystemMessage(Msg.info("Server " + settings.value().serverId() + " -> " + settings.value().endpoint()));
        ItemBridgeForge.service().submit(() -> {
            BridgeResult<java.util.Map<String, Object>> health = ItemBridgeForge.service()
                    .client(settings.value()).health();
            player.server.execute(() -> player.sendSystemMessage(health.ok()
                    ? Msg.info("Backend: " + health.value().get("stats"))
                    : Msg.error(health.message())));
        });
    }

    public static void announcePending(ServerPlayer player) {
        if (!ForgeBridgeConfig.announceOnJoin()) {
            return;
        }
        BridgeResult<BridgeSettings> settings = ForgeBridgeConfig.settings();
        if (settings.failed()) {
            return;
        }
        PlayerRef owner = ref(player);
        ItemBridgeForge.service().submit(() -> {
            BridgeResult<List<Receipts.InboxEntry>> result = ItemBridgeForge.service()
                    .client(settings.value()).inbox(owner, 5);
            if (result.failed() || result.value().isEmpty()) {
                return;
            }
            int pending = result.value().size();
            player.server.execute(() -> player.sendSystemMessage(
                    Msg.info("You have " + pending + " key(s) waiting - /bridge list")));
        });
    }

    /** Gives stacks to the player, dropping whatever does not fit. */
    public static void deliver(ServerPlayer player, List<ItemStack> stacks) {
        for (ItemStack stack : stacks) {
            if (stack == null || stack.isEmpty()) {
                continue;
            }
            if (!player.getInventory().add(stack)) {
                player.drop(stack, false);
            }
        }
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

