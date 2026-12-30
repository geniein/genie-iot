package flow.data;

import java.time.YearMonth;
import java.util.List;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class UsageApiTest {
    @Test void proratesAndRoundsOnlyAfterAggregation(){
        assertEquals(31104,UsageApi.charge(311040000,100,1000000));
        assertEquals(1,UsageApi.charge(5000,100,1000000));
        assertEquals(0,UsageApi.charge(4999,100,1000000));
        assertEquals(30000,UsageApi.charge(29,30000,29));
        assertEquals(968,UsageApi.charge(1,30000,31));
        assertEquals(7776000,UsageApi.charge(77760000000L,100,1000000));
    }

    @Test void reactivationAndRenameDoNotDoubleCount(){
        var spans=List.of(
            new UsageApi.Span("a","one","2028-02-01","2028-02-02",false),
            new UsageApi.Span("a","renamed","2028-02-02","2028-02-03",false),
            new UsageApi.Span("a","renamed","2028-02-29","2028-02-29",true),
            new UsageApi.Span("b","two","2028-02-29","2028-02-29",false));
        long[] daily=new long[29];
        var devices=UsageApi.devices(spans,YearMonth.of(2028,2),daily,true);
        assertEquals(2,devices.size());
        assertEquals(4,devices.getFirst().days());
        assertEquals("renamed",devices.getFirst().name());
        assertTrue(devices.getFirst().active());
        assertFalse(devices.getLast().active());
        assertEquals(1,daily[1]);
        assertEquals(0,daily[3]);
        assertEquals(2,daily[28]);
    }
}
