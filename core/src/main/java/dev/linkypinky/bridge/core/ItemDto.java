package dev.linkypinky.bridge.core;

/** A single inventory stack as it travels over the bridge. */
public record ItemDto(String id, int count, String nbt, Integer slot) {

    public ItemDto {
        if (id == null || id.isEmpty()) {
            throw new IllegalArgumentException("item id is required");
        }
        if (count < 1 || count > 255) {
            throw new IllegalArgumentException("item count must be 1..255, got " + count);
        }
        nbt = nbt == null ? "" : nbt;
    }

    public ItemDto(String id, int count, String nbt) {
        this(id, count, nbt, null);
    }

    public java.util.Map<String, Object> toJson() {
        java.util.Map<String, Object> map = Json.object();
        map.put("id", id);
        map.put("count", count);
        if (!nbt.isEmpty()) {
            map.put("nbt", nbt);
        }
        if (slot != null) {
            map.put("slot", slot);
        }
        return map;
    }

    public static ItemDto fromJson(Object value) {
        java.util.Map<String, Object> map = Json.asMap(value);
        if (map == null) {
            throw new Json.JsonException("item must be an object");
        }
        String id = Json.asString(map.get("id"), null);
        if (id == null) {
            throw new Json.JsonException("item is missing an id");
        }
        int count = Json.asInt(map.get("count"), 1);
        String nbt = Json.asString(map.get("nbt"), "");
        Integer slot = map.containsKey("slot") ? Json.asInt(map.get("slot"), 0) : null;
        return new ItemDto(id, count, nbt, slot);
    }
}
