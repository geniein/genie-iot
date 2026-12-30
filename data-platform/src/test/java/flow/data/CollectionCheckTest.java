package flow.data;

import java.util.*;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static flow.data.ModelStore.*;

class CollectionCheckTest {
    private CollectionCheck.Report check(Model m) {
        return new CollectionCheck().run("team",m,new Signals(Map.of("team",m)),new TagEngine(10),
                new IndustrialMqtt.Status("offline",0,0,0,false,0,0,0,1,0,0,null),
                new IngestQueue.Stats(10,10,0),
                new Historian.Metrics(1,10,100,0,0,0,0,true,true,30,30,0,0,0));
    }

    @Test void emptyTeamAndEngineFailures() {
        var report=check(Model.empty());
        assertEquals(0,report.total());
        assertEquals(List.of("MQTT_OFFLINE","STORAGE_BLOCKED","WRITE_FAILED","QUEUE_FULL",
                "NO_ASSETS","NO_BINDINGS"),report.blockers());
        assertEquals(List.of("BACKLOG","ACK_PENDING"),report.warnings());
    }

    @Test void countsIncludeRowsBeyondLimit() {
        var template=new Template("pump",List.of(new Field("rpm",Kind.NUMBER,"")));
        var assets=IntStream.range(0,503).mapToObj(i->new Asset("pump"+i,"pump")).toList();
        var model=new Model(1,List.of(new Source("s","PLC",5000,true)),List.of(template),assets,
                List.of(new Binding("pump0","rpm","s","D1",1,0,null)),List.of());
        var report=check(model);
        assertEquals(503,report.total());
        assertEquals(Map.of("WAITING",1,"UNBOUND",502),report.counts());
        assertEquals(500,report.issues().size());
        assertEquals("PLC",report.issues().getFirst().source());
    }
}
