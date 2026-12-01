package dev.linkypinky.bridge.core;

/** Raised when the bridge cannot honour an operation; carries a stable code. */
public class BridgeException extends RuntimeException {

    private final String code;

    public BridgeException(String code, String message) {
        super(message);
        this.code = code == null ? "bridge_error" : code;
    }

    public BridgeException(String code, String message, Throwable cause) {
        super(message, cause);
        this.code = code == null ? "bridge_error" : code;
    }

    public String code() {
        return code;
    }
}
