package dev.linkypinky.bridge.core;

/**
 * Uniform outcome for every bridge call: either a value or a machine readable
 * error code plus a message that is safe to show to a player.
 */
public record BridgeResult<T>(boolean ok, T value, String error, String message) {

    public static <T> BridgeResult<T> success(T value) {
        return new BridgeResult<>(true, value, null, null);
    }

    public static <T> BridgeResult<T> failure(String error, String message) {
        return new BridgeResult<>(false, null, error, message == null ? "Something went wrong." : message);
    }

    public boolean failed() {
        return !ok;
    }

    public T orElseThrow() {
        if (!ok) {
            throw new BridgeException(error, message);
        }
        return value;
    }
}
