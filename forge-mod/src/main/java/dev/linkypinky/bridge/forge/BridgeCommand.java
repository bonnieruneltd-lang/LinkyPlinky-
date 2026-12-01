package dev.linkypinky.bridge.forge;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.context.CommandContext;
import net.minecraft.commands.CommandSourceStack;
import net.minecraft.commands.Commands;
import net.minecraft.server.level.ServerPlayer;

/**
 * {@code /bridge send|claim|list|cancel|status}.
 *
 * <p>No client mod required: everything is server side.</p>
 */
public final class BridgeCommand {

    private BridgeCommand() {
    }

    public static void register(CommandDispatcher<CommandSourceStack> dispatcher) {
        dispatcher.register(Commands.literal("bridge")
                .then(Commands.literal("send")
                        .executes(context -> asPlayer(context, player -> {
                            LockerMenu.open(player, ForgeBridgeConfig.menuRows());
                            return 1;
                        })))
                .then(Commands.literal("gift")
                        .then(Commands.argument("target", StringArgumentType.word())
                                .executes(context -> asPlayer(context, player -> {
                                    BridgeActions.openGiftLocker(player, StringArgumentType.getString(context, "target"), null);
                                    return 1;
                                }))
                                .then(Commands.argument("note", StringArgumentType.greedyString())
                                        .executes(context -> asPlayer(context, player -> {
                                            BridgeActions.openGiftLocker(player,
                                                    StringArgumentType.getString(context, "target"),
                                                    StringArgumentType.getString(context, "note"));
                                            return 1;
                                        })))))
                .then(Commands.literal("accept")
                        .then(Commands.argument("key", StringArgumentType.word())
                                .executes(context -> asPlayer(context, player -> {
                                    BridgeActions.acceptGift(player, StringArgumentType.getString(context, "key"));
                                    return 1;
                                }))))
                .then(Commands.literal("approve")
                        .requires(source -> source.hasPermission(2))
                        .then(Commands.argument("key", StringArgumentType.word())
                                .executes(context -> asPlayer(context, player -> {
                                    BridgeActions.approveGift(player, StringArgumentType.getString(context, "key"));
                                    return 1;
                                }))))
                .then(Commands.literal("untrust")
                        .then(Commands.argument("target", StringArgumentType.word())
                                .executes(context -> asPlayer(context, player -> {
                                    BridgeActions.untrust(player, StringArgumentType.getString(context, "target"));
                                    return 1;
                                }))))
                .then(Commands.literal("reject")
                        .then(Commands.argument("key", StringArgumentType.word())
                                .executes(context -> asPlayer(context, player -> {
                                    BridgeActions.rejectGift(player, StringArgumentType.getString(context, "key"),
                                            context.getSource().hasPermission(2), null);
                                    return 1;
                                }))
                                .then(Commands.argument("reason", StringArgumentType.greedyString())
                                        .executes(context -> asPlayer(context, player -> {
                                            BridgeActions.rejectGift(player, StringArgumentType.getString(context, "key"),
                                                    context.getSource().hasPermission(2),
                                                    StringArgumentType.getString(context, "reason"));
                                            return 1;
                                        })))))
                .then(Commands.literal("claim")
                        .then(Commands.argument("key", StringArgumentType.word())
                                .executes(context -> asPlayer(context, player -> {
                                    BridgeActions.claim(player, StringArgumentType.getString(context, "key"), false);
                                    return 1;
                                }))
                                .then(Commands.literal("--force")
                                        .executes(context -> asPlayer(context, player -> {
                                            BridgeActions.claim(player, StringArgumentType.getString(context, "key"), true);
                                            return 1;
                                        })))))
                .then(Commands.literal("list")
                        .executes(context -> asPlayer(context, player -> {
                            BridgeActions.list(player);
                            return 1;
                        })))
                .then(Commands.literal("cancel")
                        .then(Commands.argument("key", StringArgumentType.word())
                                .executes(context -> asPlayer(context, player -> {
                                    BridgeActions.cancel(player, StringArgumentType.getString(context, "key"));
                                    return 1;
                                }))))
                .then(Commands.literal("status")
                        .requires(source -> source.hasPermission(2))
                        .executes(context -> asPlayer(context, player -> {
                            BridgeActions.status(player);
                            return 1;
                        })))
                .then(Commands.literal("help")
                        .executes(context -> {
                            help(context.getSource());
                            return 1;
                        }))
                .executes(context -> {
                    help(context.getSource());
                    return 1;
                }));
    }

    private interface PlayerAction {
        int run(ServerPlayer player);
    }

    private static int asPlayer(CommandContext<CommandSourceStack> context, PlayerAction action) {
        ServerPlayer player = context.getSource().getPlayer();
        if (player == null) {
            context.getSource().sendFailure(Msg.error("That command has to be run by a player."));
            return 0;
        }
        return action.run(player);
    }

    private static void help(CommandSourceStack source) {
        source.sendSuccess(() -> Msg.info("ItemBridge - move items between your servers"), false);
        source.sendSuccess(() -> Msg.info(" /bridge send - open the transfer locker"), false);
        source.sendSuccess(() -> Msg.info(" /bridge claim <key> [--force] - redeem a key here"), false);
        source.sendSuccess(() -> Msg.info(" /bridge list - keys waiting for you"), false);
        source.sendSuccess(() -> Msg.info(" /bridge cancel <key> - throw a key away"), false);
        if (source.hasPermission(2)) {
            source.sendSuccess(() -> Msg.info(" /bridge status - backend health"), false);
        }
        source.sendSuccess(() -> Msg.info("Keys look like ABCD-1234, are bound to your account and expire."), false);
    }
}
