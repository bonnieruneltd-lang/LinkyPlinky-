package dev.linkypinky.bridge.core;

import java.util.Locale;

/**
 * Claim keys are 8 Crockford-base32 characters shown as {@code XXXX-XXXX}.
 * Players read them aloud, retype them and sometimes confuse I/L/O with 1/0,
 * so every client normalises before talking to the backend.
 */
public final class ClaimKey {

    private static final String ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

    private ClaimKey() {
    }

    /** Returns the canonical form, or {@code null} when the input cannot be a key. */
    public static String normalize(String input) {
        if (input == null) {
            return null;
        }
        String compact = input.toUpperCase(Locale.ROOT).replaceAll("[^A-Z0-9]", "");
        if (compact.length() != 8) {
            return null;
        }
        StringBuilder sb = new StringBuilder(9);
        for (int i = 0; i < compact.length(); i++) {
            char c = compact.charAt(i);
            c = switch (c) {
                case 'I', 'L' -> '1';
                case 'O', 'U' -> '0';
                default -> c;
            };
            if (ALPHABET.indexOf(c) < 0) {
                return null;
            }
            if (i == 4) {
                sb.append('-');
            }
            sb.append(c);
        }
        return sb.toString();
    }

    public static boolean isCanonical(String input) {
        return input != null && input.matches("^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$");
    }
}
