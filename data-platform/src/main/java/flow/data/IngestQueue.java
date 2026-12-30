package flow.data;

import jakarta.annotation.PreDestroy;
import java.util.concurrent.*;
import java.util.function.BooleanSupplier;
import java.util.concurrent.atomic.LongAdder;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
final class IngestQueue {
    record Stats(int pending, int capacity, long refused) {}
    private final ThreadPoolExecutor executor;
    private final LongAdder refused = new LongAdder();
    private final TagEngine engine;
    private final int capacity;

    IngestQueue(TagEngine engine, Monitoring monitoring, @Value("${FLOW_DATA_QUEUE:128}") int capacity) {
        if (capacity < 1 || capacity > 4096) throw new IllegalArgumentException("Invalid FLOW_DATA_QUEUE");
        this.capacity = capacity;
        this.engine = engine;
        executor = new ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS,
                new ArrayBlockingQueue<>(capacity), Thread.ofPlatform().name("data-commit").factory());
    }

    TagEngine.Result submit(TagEngine.Batch batch) {
        return submit(batch, () -> true);
    }

    TagEngine.Result submit(TagEngine.Batch batch, BooleanSupplier enabled) {
        try {
            return executor.submit(() -> {
                synchronized (engine) {
                    if (!enabled.getAsBoolean()) throw new IllegalArgumentException("Source disabled");
                    return engine.ingest(batch);
                }
            }).get();
        } catch (RejectedExecutionException e) {
            refused.increment();
            throw e;
        } catch (ExecutionException e) {
            if (e.getCause() instanceof RuntimeException cause) throw cause;
            throw new IllegalStateException(e.getCause());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new RejectedExecutionException(e);
        }
    }

    Stats stats() { return new Stats(executor.getQueue().size(), capacity, refused.sum()); }
    @PreDestroy void close() { executor.close(); }
}
