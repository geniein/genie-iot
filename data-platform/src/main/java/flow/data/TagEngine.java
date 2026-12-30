package flow.data;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.*;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
final class TagEngine {
    enum Quality { GOOD, BAD, UNCERTAIN }
    record Point(String tag, JsonNode value, Quality quality) {}
    record Batch(String team, String source, long timestamp, List<Point> points) {}
    record Key(String team, String source, String tag) {}
    record Sample(long timestamp, JsonNode value, Quality quality) {}
    record Result(int updated, int ignored) {}
    record Stats(int tags, int capacity, long updated, long ignored, long lastReceived) {}
    static final class CapacityExceeded extends RuntimeException {}

    private static final Pattern ID = Pattern.compile("[\\p{L}\\p{N}_.: -]{1,128}");
    private final NavigableMap<Key, Sample> latest = new TreeMap<>(
            Comparator.comparing(Key::team).thenComparing(Key::source).thenComparing(Key::tag));
    private final int capacity;
    private long updated, ignored, lastReceived;
    private volatile java.util.function.BiConsumer<Set<Key>,Map<Key,Sample>> journal = (keys,late) -> {};
    void beforePublish(java.util.function.BiConsumer<Set<Key>,Map<Key,Sample>> callback) { journal=callback; }
    void beforePublish(java.util.function.Consumer<Set<Key>> callback) { journal = (keys,late)->callback.accept(keys); }
    private volatile java.util.function.Consumer<Set<Key>> batchObserver = keys -> {};
    void onBatch(java.util.function.Consumer<Set<Key>> callback) { batchObserver = callback; }
    private volatile java.util.function.BiConsumer<Key, Sample> observer = (key, sample) -> {};
    void onChange(java.util.function.BiConsumer<Key, Sample> callback) { observer = callback; }

    TagEngine(@Value("${FLOW_DATA_MAX_TAGS:100000}") int capacity) {
        if (capacity < 1) throw new IllegalArgumentException("Invalid capacity");
        this.capacity = capacity;
    }

    static void validate(String id) {
        if (id == null || id.isBlank() || !id.equals(id.strip()) || !ID.matcher(id).matches())
            throw new IllegalArgumentException();
    }

    Result ingest(Batch batch) { return commit(validateBatch(batch)); }

    static Map<Key,Sample> validateBatch(Batch batch) {
        validate(batch.team());
        validate(batch.source());
        if (batch.timestamp() <= 0 || batch.timestamp() > System.currentTimeMillis() + 60_000
                || batch.points() == null || batch.points().isEmpty() || batch.points().size() > 500)
            throw new IllegalArgumentException();
        Map<Key, Sample> incoming = new HashMap<>();
        for (Point point : batch.points()) {
            if (point == null || point.quality() == null) throw new IllegalArgumentException();
            validate(point.tag());
            JsonNode v = point.value();
            if (v == null || !(v.isBoolean() || (v.isNumber() && Double.isFinite(v.doubleValue()))
                    || (v.isTextual() && v.textValue().length() <= 512)))
                throw new IllegalArgumentException();
            Key key = new Key(batch.team(), batch.source(), point.tag());
            if (incoming.put(key, new Sample(batch.timestamp(), v, point.quality())) != null)
                throw new IllegalArgumentException();
        }
        return incoming;
    }

    // A batch either fits entirely or leaves the cache unchanged.
    private synchronized Result commit(Map<Key, Sample> batch) {
        long additions = batch.keySet().stream().filter(k -> !latest.containsKey(k)).count();
        if (latest.size() + additions > capacity) throw new CapacityExceeded();
        var prior = new HashMap<Key,Sample>();
        Set<Key> changes = prior.keySet();
        var late=new HashMap<Key,Sample>();
        for (var entry : batch.entrySet()) {
            Sample old = latest.get(entry.getKey());
            if (old == null || old.timestamp() < entry.getValue().timestamp()) {
                latest.put(entry.getKey(), entry.getValue());
                prior.put(entry.getKey(),old);
            } else if(old.timestamp()>entry.getValue().timestamp()) {
                late.put(entry.getKey(),entry.getValue());
            }
        }
        int count = changes.size();
        if (count>0 || !late.isEmpty()) {
            try { journal.accept(changes,late); }
            catch (RuntimeException e) {
                prior.forEach((k,s)->{ if(s==null) latest.remove(k); else latest.put(k,s); });
                throw e;
            }
        }
        if(count>0){
            for (Key k:changes) observer.accept(k,latest.get(k));
            batchObserver.accept(changes);
        }
        lastReceived = System.currentTimeMillis();
        updated += count;
        ignored += batch.size() - count;
        return new Result(count, batch.size() - count);
    }

    synchronized Sample read(Key key) { return latest.get(key); }
    record TagRow(String tag, Sample sample, boolean stale) {}
    record Page(List<TagRow> rows, boolean more) {}

    synchronized Page page(String team, String source, String after, String query, long staleMs) {
        var rows = new ArrayList<TagRow>();
        long now = System.currentTimeMillis();
        for (var entry : latest.tailMap(new Key(team, source, after), false).entrySet()) {
            Key key = entry.getKey();
            if (!key.team().equals(team) || !key.source().equals(source)) break;
            if (!key.tag().contains(query)) continue;
            if (rows.size() == 100) return new Page(rows, true);
            Sample sample = entry.getValue();
            rows.add(new TagRow(key.tag(), sample, now - sample.timestamp() > staleMs));
        }
        return new Page(rows, false);
    }

    synchronized void removeSource(String team, String source) {
        var keys = latest.tailMap(new Key(team, source, ""),false).keySet().iterator();
        while (keys.hasNext()) {
            Key next = keys.next();
            if (!team.equals(next.team()) || !source.equals(next.source())) break;
            keys.remove();
        }
    }

    synchronized Stats stats() { return new Stats(latest.size(), capacity, updated, ignored, lastReceived); }
}
