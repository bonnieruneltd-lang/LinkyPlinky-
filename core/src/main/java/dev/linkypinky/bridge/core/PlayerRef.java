package dev.linkypinky.bridge.core;

import java.util.Map;
import java.util.regex.Pattern;

/** A Minecraft account, identified by its (cross-server) Mojang UUID. */
public record PlayerRef(String uuid, String name) {

    private static final Pattern UUID_PATTERN =
            Pattern.compile("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$");
    private static final Pattern NAME_PATTERN = Pattern.compile("^[A-Za-z0-9_.-]{1,16}$");

    public PlayerRef {
        if (uuid == null || !UUID_PATTERN.matcher(uuid).matches()) {
            throw new IllegalArgumentException("not a Minecraft UUID: " + uuid);
        }
        if (name == null || !NAME_PATTERN.matcher(name).matches()) {
            throw new IllegalArgumentException("not a Minecraft name: " + name);
        }
        uuid = uuid.toLowerCase();
    }

    public Map<String, Object> toJson() {
        Map<String, Object> map = Json.object();
        map.put("uuid", uuid);
        map.put("name", name);
        return map;
    }
}
