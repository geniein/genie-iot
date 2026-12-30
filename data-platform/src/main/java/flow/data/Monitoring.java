package flow.data;

import java.math.BigDecimal;
import java.util.*;
import java.util.concurrent.*;
import jakarta.annotation.PreDestroy;
import org.springframework.stereotype.Component;
import static flow.data.ModelStore.*;

@Component
final class Monitoring {
    private final TagEngine tags;
    private final Historian history;
    private final ModelStore store;
    private final Map<String,Alarm.State> states;
    private final ScheduledExecutorService clock=Executors.newSingleThreadScheduledExecutor();
    private volatile long errors;

    Monitoring(TagEngine tags, Historian history, ModelStore store) throws Exception {
        this.tags=tags;
        this.history=history;
        this.store=store;
        states=history.restore();
        if (store.configured()) {
            tags.beforePublish(this::record);
            clock.scheduleWithFixedDelay(()->{
                try { synchronized(tags) { record(Set.of(),Map.of()); } }
                catch(RuntimeException failure) { errors++; }
            },250,250,TimeUnit.MILLISECONDS);
        }
    }
    private Historian.Row event(String team,Alarm.Rule r,String action,Alarm.State s,Object value,String actor,long now) {
        return new Historian.Row(team,"EVENT",r.asset(),r.property(),now,value,action,"",r.id(),r.name(),actor,s);
    }
    // Runs under the tag lock. State transitions are visible only after the journal write.
    private final Map<Signals.Id,Signals.Value> recorded=new HashMap<>();
    private Signals previous;
    static boolean keep(Signals.Value last,Signals.Value current,BigDecimal band,long heartbeat){
        if(last==null || band==null || band.signum()==0 || !last.quality().equals(current.quality())
                || current.time()-last.time()>=heartbeat || current.time()<=last.time()) return true;
        return !(last.value() instanceof BigDecimal a && current.value() instanceof BigDecimal b)
                || b.subtract(a).abs().compareTo(band)>=0;
    }
    private void record(Set<TagEngine.Key> changed, Map<TagEngine.Key,TagEngine.Sample> late) {
        var index=store.signals;
        long now=System.currentTimeMillis();
        var rows=new ArrayList<Historian.Row>();
        // Late points belong to raw history only. Never replay alarms or property events.
        late.forEach((k,s)->rows.add(new Historian.Row(k.team(),"TAG",k.source(),k.tag(),
                s.timestamp(),s.value(),s.quality().name(),"",null,null,null,null)));
        if(changed.isEmpty() && !late.isEmpty()){ history.append(rows); return; }
        if(previous!=index){ recorded.clear(); previous=index; }
        var accepted=new HashMap<Signals.Id,Signals.Value>();
        var affected=new LinkedHashSet<Signals.Signal>();
        var transitions=new HashMap<String,Alarm.State>();
        for (var k:changed) {
            var s=tags.read(k);
            rows.add(new Historian.Row(k.team(),"TAG",k.source(),k.tag(),s.timestamp(),s.value(),s.quality().name(),"",null,null,null,null));
            affected.addAll(index.changes.getOrDefault(k,List.of()));
        }
        if (changed.isEmpty()) for (var id:index.rules.keySet()) affected.add(index.signals.get(id));
        for (var sig:affected) {
            var id=sig.id();
            var v=sig.read(tags);
            if (!changed.isEmpty() && v.time()>0 && (sig.binding()==null ||
                keep(recorded.get(id),v,sig.binding().deadband(),sig.source().staleMs()))) {
                if(sig.binding()!=null && sig.binding().deadband()!=null && sig.binding().deadband().signum()>0)
                    accepted.put(id,v);
                rows.add(new Historian.Row(id.team(),"PROPERTY",id.asset(),id.property(),v.time(),v.value(),v.quality(),sig.unit(),null,null,null,null));
            }
            for (var rule:index.rules.getOrDefault(id,List.of())) {
                var old=states.getOrDefault(rule.id(),Alarm.State.initial());
                var next=old.advance(rule,v.quality(),(BigDecimal)v.value(),now);
                transitions.put(rule.id(),next);
                if (old.raised()!=next.raised())
                    index.catalogs.get(id.team()).notify(rows,event(id.team(),rule,next.raised()==0?"CLEAR":"RAISE",next,v.value(),null,now));
            }
        }
        history.append(rows);
        recorded.putAll(accepted);
        states.putAll(transitions);
    }

    void acknowledge(String team,Model m,String id,Long raised,String actor) {
        synchronized(tags) {
            var r=m.rules().stream().filter(x->x.id().equals(id)).findFirst().orElseThrow(IllegalArgumentException::new);
            if (raised==null || actor==null) throw new IllegalArgumentException();
            long now=System.currentTimeMillis();
            var next=states.getOrDefault(id,Alarm.State.initial()).acknowledge(raised,now);
            var rows=new ArrayList<Historian.Row>();
            m.catalog().notify(rows,event(team,r,"ACK",next,null,actor,now));
            history.append(rows);
            states.put(id,next);
        }
    }
    Map<String,Alarm.State> current(Model m) {
        synchronized(tags) {
            var result=new HashMap<String,Alarm.State>();
            for (var r:m.rules()) result.put(r.id(),states.getOrDefault(r.id(),Alarm.State.initial()));
            return result;
        }
    }
    Map<String,Object> metrics() {
        var runtime=Runtime.getRuntime();
        return Map.of("tags",tags.stats(),"history",history.metrics(),"alarmErrors",errors,
                "heap",runtime.totalMemory()-runtime.freeMemory(),"maxHeap",runtime.maxMemory(),
                "uptime",java.lang.management.ManagementFactory.getRuntimeMXBean().getUptime());
    }
    @PreDestroy void close() { clock.shutdownNow(); }
}
