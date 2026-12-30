package flow.data;

import java.math.BigDecimal;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class DeadbandTest {
    @Test void thresholdIncludesBoundaryAndNeverHidesQualityOrHeartbeat(){
        var last=new Signals.Value(BigDecimal.TEN,"GOOD",1000);
        var band=BigDecimal.ONE;
        assertTrue(Monitoring.keep(null,last,band,5000));
        assertFalse(Monitoring.keep(last,new Signals.Value(new BigDecimal("10.9"),"GOOD",1001),band,5000));
        assertTrue(Monitoring.keep(last,new Signals.Value(new BigDecimal("9"),"GOOD",1001),band,5000));
        assertTrue(Monitoring.keep(last,new Signals.Value(BigDecimal.TEN,"BAD",1001),band,5000));
        assertTrue(Monitoring.keep(last,new Signals.Value(BigDecimal.TEN,"GOOD",6000),band,5000));
    }
}
