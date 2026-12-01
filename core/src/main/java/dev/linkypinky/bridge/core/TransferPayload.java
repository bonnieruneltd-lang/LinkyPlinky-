package dev.linkypinky.bridge.core;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * The wire format for everything that crosses the bridge.
 *
 * <p>{@code nbt} holds base64-encoded item data produced by the source server.
 * Both ends must run the same Minecraft version for the bytes to be
 * interpretable &mdash; {@link #dataVersion()} is carried so the receiving side
 * can refuse politely instead of corrupting an inventory.</p>
 */
public record TransferPayload(
        int format,
        String mcVersion,
        int dataVersion,
        String loader,
        List<ItemDto> items
) {

    public static final int CURRENT_FORMAT = 1;

    public TransferPayload {
        if (items == null) {
            items = List.of();
        }
        items = List.copyOf(items);
    }

    public static TransferPayload of(String mcVersion, int dataVersion, String loader, List<ItemDto> items) {
        return new TransferPayload(CURRENT_FORMAT, mcVersion, dataVersion, loader, items);
    }

    public int itemCount() {
        return items.size();
    }

    public boolean isEmpty() {
        return items.isEmpty();
    }

    public Map<String, Object> toJson() {
        Map<String, Object> map = Json.object();
        map.put("format", format);
        if (mcVersion != null) {
            map.put("mcVersion", mcVersion);
        }
        if (dataVersion > 0) {
            map.put("dataVersion", dataVersion);
        }
        if (loader != null) {
            map.put("loader", loader);
        }
        List<Object> encoded = new ArrayList<>(items.size());
        for (ItemDto item : items) {
            encoded.add(item.toJson());
        }
        map.put("items", encoded);
        return map;
    }

    public static TransferPayload fromJson(Object value) {
        Map<String, Object> map = Json.asMap(value);
        if (map == null) {
            throw new Json.JsonException("payload must be an object");
        }
        int format = Json.asInt(map.get("format"), CURRENT_FORMAT);
        if (format != CURRENT_FORMAT) {
            throw new BridgeException("unsupported_format",
                    "This transfer uses payload format " + format + " but this server speaks " + CURRENT_FORMAT + ".");
        }
        List<Object> rawItems = Json.asList(map.get("items"));
        List<ItemDto> items = new ArrayList<>();
        if (rawItems != null) {
            for (Object raw : rawItems) {
                items.add(ItemDto.fromJson(raw));
            }
        }
        return new TransferPayload(
                format,
                Json.asString(map.get("mcVersion"), null),
                Json.asInt(map.get("dataVersion"), 0),
                Json.asString(map.get("loader"), null),
                items);
    }
}
