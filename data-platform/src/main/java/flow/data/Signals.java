package flow.data;

import java.util.*;
import static flow.data.ModelStore.*;

/** Precompiled tag dependencies for history and alarms. */
final class Signals {
    record Id(String team,String asset,String property) {}
    record Value(Object value,String quality,long time) {}
    record Signal(Id id,String unit,Binding binding,Field field,Source source,Formula.Plan plan) {
        Value read(TagEngine tags) {
            if (plan!=null) {
                var result=plan.calculate(plan.snapshot(tags));
                return new Value(result.value(),result.state(),result.timestamp());
            }
            var point=tags.read(new TagEngine.Key(id.team(),source.id(),binding.tag()));
            if (!source.enabled() || point==null) return new Value(null,source.enabled()?"WAITING":"DISABLED",0);
            var r=ModelsApi.evaluate(field,binding,point,source.staleMs());
            return new Value(r.value(),r.state(),r.timestamp());
        }
    }
    record Address(String uid,String path,String topic){}
    final Map<Id,Address> addresses=new HashMap<>();
    final Map<TagEngine.Key,List<Signal>> changes=new HashMap<>();
    final Map<String,Model> revisions;
    final Map<Id,Signal> signals=new HashMap<>();
    final Map<Id,List<Alarm.Rule>> rules=new HashMap<>();
    final Map<String,Catalog> catalogs=new HashMap<>();
    Signals(Map<String,Model> models) {
        revisions=Map.copyOf(models);
        models.forEach((team,m)->{
            catalogs.put(team,m.catalog());
            var sources=new HashMap<String,Source>();
            m.sources().forEach(s->sources.put(s.id(),s));
            var fields=new HashMap<Id,Field>();
            var templates=new HashMap<String,Template>();
            m.templates().forEach(t->templates.put(t.name(),t));
            for (Asset a:m.assets()) for (Field f:templates.get(a.template()).fields())
                fields.put(new Id(team,a.name(),f.name()),f);
            for (Binding b:m.bindings()) {
                var id=new Id(team,b.asset(),b.property());
                Field field=fields.get(id);
                var sig=new Signal(id,field.unit(),b,field,sources.get(b.source()),null);
                signals.put(id,sig);
                changes.computeIfAbsent(new TagEngine.Key(team,b.source(),b.tag()),k->new ArrayList<>()).add(sig);
            }
            for (Formula f:m.formulas()) {
                var id=new Id(team,f.asset(),f.property());
                var plan=f.compile(team,m);
                var sig=new Signal(id,f.unit(),null,null,null,plan);
                signals.put(id,sig);
                for (var input:plan.operands())
                    changes.computeIfAbsent(input.key(),k->new ArrayList<>()).add(sig);
            }
            var paths=Namespace.paths(m);
            var ids=new HashMap<String,String>();
            m.assets().forEach(a->ids.put(a.name(),a.uid()));
            for(var signal:signals.values()){
                var id=signal.id();
                if(!team.equals(id.team()))continue;
                if(signal.plan()==null?!signal.source().enabled():
                    signal.plan().operands().stream().anyMatch(o->!o.source().enabled()))continue;
                var path=paths.get(id.asset())+"/"+id.property();
                addresses.put(id,new Address(ids.get(id.asset()),path,"uns/v1/"+team+"/"+path));
            }
            for (Alarm.Rule r:m.rules()) rules.computeIfAbsent(new Id(team,r.asset(),r.property()),k->new ArrayList<>()).add(r);
        });
    }
}
