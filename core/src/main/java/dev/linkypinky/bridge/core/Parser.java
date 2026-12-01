package dev.linkypinky.bridge.core;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Recursive-descent JSON parser backing {@link Json}. */
final class Parser {

    private final String text;
    private int pos;

    Parser(String text) {
        this.text = text == null ? "" : text;
    }

    int position() {
        return pos;
    }

    boolean atEnd() {
        return pos >= text.length();
    }

    void skipWhitespace() {
        while (pos < text.length()) {
            char c = text.charAt(pos);
            if (c == ' ' || c == '\t' || c == '\n' || c == '\r') {
                pos++;
            } else {
                break;
            }
        }
    }

    Object parseValue() {
        skipWhitespace();
        if (atEnd()) {
            throw new Json.JsonException("Unexpected end of JSON input");
        }
        char c = text.charAt(pos);
        return switch (c) {
            case '{' -> parseObjectValue();
            case '[' -> parseArrayValue();
            case '"' -> parseStringValue();
            case 't' -> literal("true", Boolean.TRUE);
            case 'f' -> literal("false", Boolean.FALSE);
            case 'n' -> literal("null", null);
            default -> parseNumber();
        };
    }

    private Map<String, Object> parseObjectValue() {
        Map<String, Object> map = new LinkedHashMap<>();
        pos++; // {
        skipWhitespace();
        if (!atEnd() && text.charAt(pos) == '}') {
            pos++;
            return map;
        }
        while (true) {
            skipWhitespace();
            if (atEnd() || text.charAt(pos) != '"') {
                throw new Json.JsonException("Expected a key at position " + pos);
            }
            String key = parseStringValue();
            skipWhitespace();
            expect(':');
            Object value = parseValue();
            map.put(key, value);
            skipWhitespace();
            if (atEnd()) {
                throw new Json.JsonException("Unterminated object at position " + pos);
            }
            char c = text.charAt(pos);
            if (c == ',') {
                pos++;
                continue;
            }
            if (c == '}') {
                pos++;
                return map;
            }
            throw new Json.JsonException("Expected , or } at position " + pos);
        }
    }

    private List<Object> parseArrayValue() {
        List<Object> list = new ArrayList<>();
        pos++; // [
        skipWhitespace();
        if (!atEnd() && text.charAt(pos) == ']') {
            pos++;
            return list;
        }
        while (true) {
            list.add(parseValue());
            skipWhitespace();
            if (atEnd()) {
                throw new Json.JsonException("Unterminated array at position " + pos);
            }
            char c = text.charAt(pos);
            if (c == ',') {
                pos++;
                continue;
            }
            if (c == ']') {
                pos++;
                return list;
            }
            throw new Json.JsonException("Expected , or ] at position " + pos);
        }
    }

    private String parseStringValue() {
        StringBuilder sb = new StringBuilder();
        pos++; // opening quote
        while (true) {
            if (atEnd()) {
                throw new Json.JsonException("Unterminated string");
            }
            char c = text.charAt(pos++);
            if (c == '"') {
                return sb.toString();
            }
            if (c != '\\') {
                sb.append(c);
                continue;
            }
            if (atEnd()) {
                throw new Json.JsonException("Unterminated escape");
            }
            char esc = text.charAt(pos++);
            switch (esc) {
                case '"' -> sb.append('"');
                case '\\' -> sb.append('\\');
                case '/' -> sb.append('/');
                case 'b' -> sb.append('\b');
                case 'f' -> sb.append('\f');
                case 'n' -> sb.append('\n');
                case 'r' -> sb.append('\r');
                case 't' -> sb.append('\t');
                case 'u' -> {
                    if (pos + 4 > text.length()) {
                        throw new Json.JsonException("Truncated unicode escape");
                    }
                    sb.append((char) Integer.parseInt(text.substring(pos, pos + 4), 16));
                    pos += 4;
                }
                default -> throw new Json.JsonException("Illegal escape \\" + esc);
            }
        }
    }

    private Object parseNumber() {
        int start = pos;
        while (pos < text.length()) {
            char c = text.charAt(pos);
            if (c == '-' || c == '+' || c == '.' || c == 'e' || c == 'E' || (c >= '0' && c <= '9')) {
                pos++;
            } else {
                break;
            }
        }
        String number = text.substring(start, pos);
        if (number.isEmpty()) {
            throw new Json.JsonException("Unexpected character at position " + start);
        }
        try {
            if (number.indexOf('.') < 0 && number.indexOf('e') < 0 && number.indexOf('E') < 0) {
                return Long.valueOf(number);
            }
            return Double.valueOf(number);
        } catch (NumberFormatException e) {
            throw new Json.JsonException("Malformed number: " + number);
        }
    }

    private Object literal(String expected, Object value) {
        if (!text.startsWith(expected, pos)) {
            throw new Json.JsonException("Expected " + expected + " at position " + pos);
        }
        pos += expected.length();
        return value;
    }

    private void expect(char c) {
        if (atEnd() || text.charAt(pos) != c) {
            throw new Json.JsonException("Expected '" + c + "' at position " + pos);
        }
        pos++;
    }
}
