package flow.data;

import com.fasterxml.jackson.databind.node.IntNode;
import java.math.BigDecimal;
import java.util.List;
import org.junit.jupiter.api.Test;
import static flow.data.ModelStore.*;
import static flow.data.TagEngine.*;
import static org.junit.jupiter.api.Assertions.*;

class FormulaTest {
    @Test void grammar() {
        var args = new BigDecimal[]{BigDecimal.valueOf(3),BigDecimal.valueOf(4)};
        assertEquals(0, Formula.parse("-A + B * (2.5 + 1)",2).eval(args).compareTo(BigDecimal.valueOf(11)));
        assertThrows(ArithmeticException.class, () -> Formula.parse("A/(B-4)",2).eval(args));
        for (String bad : List.of("A","A B","A+B)","(A+B","A/","A+B+C","A+Math.abs(B)","A+B;","A+B"+" ".repeat(256)))
            assertThrows(IllegalArgumentException.class, () -> Formula.parse(bad,2),bad);
    }

    @Test void snapshotsUseScaledInputsAndEarliestExpiry() {
        var fields = List.of(new Field("T",Kind.NUMBER,"C"));
        var f = new Formula("a","mean","C","(A+B)/2",
                List.of(new Formula.Input("a","T"),new Formula.Input("b","T")),null);
        var m = new Model(1,List.of(new Source("s","source",10000,true)),
                List.of(new Template("motor",fields)),List.of(new Asset("a","motor"),new Asset("b","motor")),
                List.of(new Binding("a","T","s","x",0.1,0,null),new Binding("b","T","s","y",1,5,null)),List.of(f));
        var plan = f.compile("factory",m);
        var tags = new TagEngine(5);
        long now = System.currentTimeMillis();
        assertEquals("WAITING",plan.calculate(plan.snapshot(tags)).state());
        tags.ingest(new Batch("factory","s",now-20000,List.of(new Point("x",IntNode.valueOf(700),Quality.GOOD))));
        tags.ingest(new Batch("factory","s",now,List.of(new Point("y",IntNode.valueOf(55),Quality.GOOD))));
        var result = plan.calculate(plan.snapshot(tags));
        assertEquals("STALE",result.state());
        assertEquals(65,result.value().intValueExact());
        assertEquals(now-10000,result.expires());
        assertEquals(now,result.timestamp());
        tags.ingest(new Batch("factory","s",now+1,List.of(new Point("x",IntNode.valueOf(12),Quality.BAD))));
        assertEquals("BAD",plan.calculate(plan.snapshot(tags)).state());
    }
}
