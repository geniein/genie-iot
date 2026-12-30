package flow.data;

import java.math.BigDecimal;
import java.util.*;
import static flow.data.ModelStore.*;
import static flow.data.ModelsApi.require;

final class Alarm {
    record Rule(String id, String name, String asset, String property, String direction,
                BigDecimal threshold, BigDecimal reset, int delay, String severity) {
        void validate(Model m) {
            TagEngine.validate(name);
            require(id != null && direction != null && Set.of("HIGH","LOW").contains(direction));
            require(severity != null && Set.of("WARNING","CRITICAL").contains(severity));
            require(threshold!=null && reset!=null && Double.isFinite(threshold.doubleValue())
                    && Double.isFinite(reset.doubleValue()) && delay>=0 && delay<=86400);
            require(high() ? reset.compareTo(threshold)<=0 : reset.compareTo(threshold)>=0);
            require(m.formulas().stream().anyMatch(f -> f.asset().equals(asset) && f.property().equals(property))
                    || (m.bindings().stream().anyMatch(b -> b.asset().equals(asset) && b.property().equals(property))
                    && ModelsApi.definition(m,asset).fields().stream().anyMatch(f -> f.name().equals(property) && f.type()==Kind.NUMBER)));
        }
        boolean high() { return "HIGH".equals(direction); }
    }

    record State(long since, long raised, long acknowledged, String quality) {
        static State initial() { return new State(0,0,0,"WAITING"); }
        State advance(Rule r, String quality, BigDecimal v, long now) {
            // Unknown data breaks continuity but cannot establish a safe recovery.
            if (!"GOOD".equals(quality) || v==null) return new State(0,raised,acknowledged,quality);
            if (raised!=0) {
                boolean clear = r.high() ? v.compareTo(r.reset())<=0 : v.compareTo(r.reset())>=0;
                return clear ? new State(0,0,0,quality) : new State(0,raised,acknowledged,quality);
            }
            boolean violation = r.high() ? v.compareTo(r.threshold())>0 : v.compareTo(r.threshold())<0;
            if (!violation) return new State(0,0,0,quality);
            long start = since==0 ? now : since;
            return now-start >= r.delay()*1000L ? new State(0,now,0,quality) : new State(start,0,0,quality);
        }
        State acknowledge(long expected, long now) {
            if (raised==0 || expected!=raised || acknowledged!=0) throw new Conflict();
            return new State(0,raised,now,quality);
        }
    }
}
