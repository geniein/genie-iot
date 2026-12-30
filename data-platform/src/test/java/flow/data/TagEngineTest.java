package flow.data;

import com.fasterxml.jackson.databind.node.IntNode;
import java.util.List;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static flow.data.TagEngine.*;

class TagEngineTest {
    private static Point point(String name, int value) {
        return new Point(name, IntNode.valueOf(value), Quality.GOOD);
    }
    private static Batch batch(long timestamp, Point... points) {
        return new Batch("공장", "PLC01", timestamp, List.of(points));
    }

    @Test void rejectedBatchesNeverPartiallyUpdate() {
        var engine = new TagEngine(1);
        engine.ingest(batch(10, point("A", 1)));
        assertThrows(CapacityExceeded.class, () -> engine.ingest(batch(11, point("A", 2), point("B", 3))));
        assertThrows(IllegalArgumentException.class, () -> engine.ingest(batch(11, point("A", 2), point("A", 3))));
        assertEquals(1, engine.read(new Key("공장", "PLC01", "A")).value().intValue());
        assertEquals(1, engine.stats().updated());
    }

    @Test void lateSamplesAreJournaledWithoutPublishingOrPartialUpdates() {
        var engine = new TagEngine(2);
        var a = new Key("공장", "PLC01", "A");
        var b = new Key("공장", "PLC01", "B");
        engine.ingest(batch(20, point("A", 10)));
        var published = new java.util.ArrayList<Key>();
        engine.onChange((key, sample) -> published.add(key));
        engine.beforePublish((changed, late) -> {
            assertEquals(java.util.Set.of(b), changed);
            assertEquals(19, late.get(a).timestamp());
            throw new Historian.StorageFailure();
        });
        var mixed = batch(19, point("A", 5), point("B", 6));
        assertThrows(Historian.StorageFailure.class, () -> engine.ingest(mixed));
        assertNull(engine.read(b));
        assertTrue(published.isEmpty());
        engine.beforePublish((changed, late) -> assertEquals(5, late.get(a).value().intValue()));
        engine.ingest(mixed);
        engine.ingest(batch(19, point("A", 5)));
        assertEquals(List.of(b), published);
        assertEquals(20, engine.read(a).timestamp());
    }

    @Test void timestampComparisonIsPerTag() {
        var engine = new TagEngine(2);
        engine.ingest(batch(20, point("A", 10)));
        assertEquals(new Result(1, 1), engine.ingest(batch(19, point("A", 5), point("B", 6))));
        assertEquals(new Result(1, 1), engine.ingest(batch(20, point("A", 7), point("B", 8))));
        assertEquals(10, engine.read(new Key("공장", "PLC01", "A")).value().intValue());
        assertEquals(8, engine.read(new Key("공장", "PLC01", "B")).value().intValue());
    }
}
