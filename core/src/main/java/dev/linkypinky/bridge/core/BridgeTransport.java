package dev.linkypinky.bridge.core;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Map;

/**
 * The seam between {@link BridgeClient} logic and the network, so the client can
 * be unit tested without a live Supabase project.
 */
public interface BridgeTransport {

    /** A raw HTTP response. */
    record Response(int status, String body) {
    }

    Response execute(String method, String url, Map<String, String> headers, String body) throws Exception;

    /** Real transport backed by {@code java.net.http} (present on Java 17+). */
    final class Http implements BridgeTransport {

        private final HttpClient client;
        private final Duration timeout;

        public Http(Duration timeout) {
            this.timeout = timeout == null ? Duration.ofSeconds(15) : timeout;
            this.client = HttpClient.newBuilder()
                    .connectTimeout(this.timeout)
                    .followRedirects(HttpClient.Redirect.NORMAL)
                    .build();
        }

        @Override
        public Response execute(String method, String url, Map<String, String> headers, String body) throws Exception {
            HttpRequest.Builder builder = HttpRequest.newBuilder(URI.create(url))
                    .timeout(timeout);
            headers.forEach(builder::header);
            if (body == null) {
                builder.method(method, HttpRequest.BodyPublishers.noBody());
            } else {
                builder.method(method, HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8));
            }
            HttpResponse<String> response = client.send(builder.build(),
                    HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            return new Response(response.statusCode(), response.body());
        }
    }
}
