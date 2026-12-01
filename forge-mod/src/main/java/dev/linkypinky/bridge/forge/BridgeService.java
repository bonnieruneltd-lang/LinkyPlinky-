package dev.linkypinky.bridge.forge;

import dev.linkypinky.bridge.core.BridgeClient;
import dev.linkypinky.bridge.core.BridgeSettings;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Owns the HTTP worker threads and the cached client.
 *
 * <p>The bridge client is blocking on purpose; the server main thread must never
 * call it directly. Everything goes through {@link #submit(Runnable)} and hops
 * back with {@code server.execute(...)}.</p>
 */
public final class BridgeService {

    private final ExecutorService executor;
    private volatile BridgeClient client;
    private volatile String signature;

    public BridgeService() {
        AtomicInteger counter = new AtomicInteger();
        ThreadFactory factory = runnable -> {
            Thread thread = new Thread(runnable, "itembridge-http-" + counter.incrementAndGet());
            thread.setDaemon(true);
            return thread;
        };
        this.executor = Executors.newFixedThreadPool(2, factory);
    }

    /** Returns a client for these settings, rebuilding only when they changed. */
    public BridgeClient client(BridgeSettings settings) {
        String wanted = settings.endpoint() + "|" + settings.serverId() + "|" + settings.token() + "|" + settings.timeout();
        BridgeClient current = this.client;
        if (current != null && wanted.equals(signature)) {
            return current;
        }
        synchronized (this) {
            if (this.client == null || !wanted.equals(signature)) {
                this.client = new BridgeClient(settings);
                this.signature = wanted;
            }
            return this.client;
        }
    }

    public void submit(Runnable work) {
        executor.execute(() -> {
            try {
                work.run();
            } catch (RuntimeException failure) {
                ItemBridgeForge.LOGGER.error("Bridge task failed", failure);
            }
        });
    }

    public void shutdown() {
        executor.shutdownNow();
    }
}
