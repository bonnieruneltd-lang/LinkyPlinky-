package dev.linkypinky.bridge.forge;

import com.mojang.logging.LogUtils;
import net.minecraftforge.common.MinecraftForge;
import net.minecraftforge.fml.ModContainer;
import net.minecraftforge.fml.common.Mod;
import net.minecraftforge.fml.config.ModConfig;
import org.slf4j.Logger;

/**
 * ItemBridge for Forge 1.21.1.
 *
 * <p>Server side only: no packets, no client mod, vanilla clients can connect.
 * The mod holds a per-server bridge token (never the Supabase service key) and
 * talks to the same edge function the Folia plugin uses, which is what lets one
 * account move items between the two servers.</p>
 */
@Mod(ItemBridgeForge.MOD_ID)
public final class ItemBridgeForge {

    public static final String MOD_ID = "itembridge";
    public static final Logger LOGGER = LogUtils.getLogger();

    private static final BridgeService SERVICE = new BridgeService();

    public ItemBridgeForge(ModContainer container) {
        // Forge registers mod configs through the loading context (NeoForge's
        // ModContainer#registerConfig does not exist here).
        net.minecraftforge.fml.ModLoadingContext.get().registerConfig(ModConfig.Type.SERVER, ForgeBridgeConfig.SPEC);
        MinecraftForge.EVENT_BUS.register(this);
        LOGGER.info("ItemBridge (Forge) ready - use /bridge send to park items for your other server.");
    }

    /** Shared HTTP worker pool and client cache. */
    public static BridgeService service() {
        return SERVICE;
    }
}
