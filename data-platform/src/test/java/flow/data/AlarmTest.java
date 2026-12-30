package flow.data;

import java.math.BigDecimal;
import java.util.List;
import com.fasterxml.jackson.databind.node.IntNode;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class AlarmTest {
    static Alarm.Rule rule(String direction,int reset,int delay) {
        return new Alarm.Rule("abc","온도","A","T",direction,BigDecimal.valueOf(80),
                BigDecimal.valueOf(reset),delay,"WARNING");
    }
    @Test void continuityAndHysteresis() {
        var rule=rule("HIGH",75,10);
        var hot=BigDecimal.valueOf(81);
        var pending=Alarm.State.initial().advance(rule,"GOOD",hot,1000);
        assertEquals(0,pending.advance(rule,"GOOD",hot,10999).raised());
        var stale=pending.advance(rule,"STALE",hot,9000);
        assertEquals(0,stale.since());
        assertEquals(0,stale.advance(rule,"GOOD",hot,11000).raised());
        var active=pending.advance(rule,"GOOD",hot,11000);
        assertEquals(11000,active.raised());
        assertThrows(ModelStore.Conflict.class,()->active.acknowledge(999,12000));
        var ack=active.acknowledge(11000,12000);
        assertThrows(ModelStore.Conflict.class,()->ack.acknowledge(11000,13000));
        assertEquals(12000,ack.advance(rule,"BAD",BigDecimal.ZERO,13000).acknowledged());
        assertEquals(11000,ack.advance(rule,"GOOD",BigDecimal.valueOf(76),14000).raised());
        assertEquals(0,ack.advance(rule,"GOOD",BigDecimal.valueOf(75),15000).raised());
    }
    @Test void lowThresholdAndInputFailures() {
        var rule=rule("LOW",85,0);
        var active=Alarm.State.initial().advance(rule,"GOOD",BigDecimal.ZERO,1000);
        assertEquals(1000,active.raised());
        assertEquals(1000,active.advance(rule,"CALC_ERROR",null,2000).raised());
        assertEquals(0,active.advance(rule,"GOOD",BigDecimal.valueOf(85),3000).raised());
    }
    @Test void storageFailureRollsBackWholeBatch() {
        var tags=new TagEngine(10);
        var point=new TagEngine.Point("x",IntNode.valueOf(10),TagEngine.Quality.GOOD);
        tags.ingest(new TagEngine.Batch("t","s",10,List.of(point)));
        tags.beforePublish(keys->{throw new Historian.StorageFailure();});
        var y=new TagEngine.Point("y",IntNode.valueOf(2),TagEngine.Quality.BAD);
        tags.onBatch(keys->fail("no uncommitted output"));
        assertThrows(Historian.StorageFailure.class,()->tags.ingest(new TagEngine.Batch("t","s",11,List.of(point,y))));
        assertEquals(1,tags.stats().tags());
        assertEquals(10,tags.read(new TagEngine.Key("t","s","x")).timestamp());
    }
}
