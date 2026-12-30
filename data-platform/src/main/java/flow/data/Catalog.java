package flow.data;

import java.util.*;
import static flow.data.ModelStore.*;
import static flow.data.ModelsApi.*;

record Catalog(List<Link> links,List<Template> shapes,List<Service> services,List<Subscription> subscriptions,List<String> folders) {
    Catalog { if(folders==null) folders=List.of(); }
    Catalog(List<Link> links,List<Template> shapes,List<Service> services,List<Subscription> subscriptions){
        this(links,shapes,services,subscriptions,List.of());
    }
    record Link(String child,String target,String relation) {}
    record Service(String name,String asset,String property,String operation,String source) {}
    record Subscription(String name,String asset,String event,String filter) {}
    static Catalog empty(){ return new Catalog(List.of(),List.of(),List.of(),List.of()); }

    private static void fields(List<Field> fields){
        require(fields!=null && !fields.isEmpty() && fields.size()<=100);
        var names=new HashSet<String>();
        for(var f:fields){
            require(f!=null && f.type()!=null && f.unit()!=null && f.unit().length()<=24);
            TagEngine.validate(f.name());
            require(names.add(f.name()));
        }
    }
    List<Template> resolve(List<Template> templates){
        var modules=new HashMap<String,List<Field>>();
        for(var s:shapes){
            fields(s.fields());
            require(modules.put(s.name(),s.fields())==null);
        }
        var resolved=new HashMap<String,Template>();
        var pending=new ArrayList<>(templates);
        while(!pending.isEmpty()){
            int count=pending.size();
            pending.removeIf(t->{
                var all=new ArrayList<Field>();
                if(t.parent()!=null){
                    if(!resolved.containsKey(t.parent())) return false;
                    all.addAll(resolved.get(t.parent()).fields());
                }
                for(String name:t.shapes()){
                    require(modules.containsKey(name));
                    all.addAll(modules.get(name));
                }
                all.addAll(t.local());
                fields(all);
                require(resolved.put(t.name(),new Template(t.name(),all,t.parent(),t.shapes(),t.local()))==null);
                return true;
            });
            require(pending.size()<count);
        }
        return templates.stream().map(t->resolved.get(t.name())).toList();
    }

    void validate(Model old,Model next){
        var parents=new HashMap<String,String>();
        var assets=new HashSet<String>();
        next.assets().forEach(a->assets.add(a.name()));
        for(var l:links){
            TagEngine.validate(l.relation());
            require(assets.contains(l.child()) && assets.contains(l.target()) && !l.child().equals(l.target()));
            if("PARENT".equals(l.relation())) require(parents.put(l.child(),l.target())==null);
        }
        var done=new HashSet<String>();
        for(String child:parents.keySet()){
            var path=new HashSet<String>();
            for(String p=child;p!=null && !done.contains(p);p=parents.get(p)) require(path.add(p));
            done.addAll(path);
        }
        for(var b:next.bindings()){
            var field=definition(next,b.asset()).fields().stream().filter(f->f.name().equals(b.property()))
                .findFirst().orElseThrow(IllegalArgumentException::new);
            if(old.bindings().contains(b)) require(definition(old,b.asset()).fields().contains(field));
        }
        for(var s:services){
            TagEngine.validate(s.name());
            if("REMOTE".equals(s.operation())){
                definition(next,s.asset());
                source(next,s.source());
                require(s.property()==null);
                continue;
            }
            require(s.source()==null);
            require(s.operation()!=null && Set.of("READ","ABOVE","BELOW").contains(s.operation()));
            var field=definition(next,s.asset()).fields().stream().filter(f->f.name().equals(s.property()))
                .findFirst().orElseThrow(IllegalArgumentException::new);
            require("READ".equals(s.operation()) || field.type()==Kind.NUMBER);
        }
        for(var s:subscriptions){
            TagEngine.validate(s.name());
            require(assets.contains(s.asset()) && s.event()!=null && Set.of("RAISE","ACK","CLEAR","SERVICE").contains(s.event()));
            if(s.filter()!=null) require("SERVICE".equals(s.event())
                ? services.stream().anyMatch(x->x.asset().equals(s.asset()) && x.name().equals(s.filter()))
                : next.rules().stream().anyMatch(x->x.asset().equals(s.asset()) && x.name().equals(s.filter())));
        }
    }

    void notify(List<Historian.Row> rows,Historian.Row event){
        rows.add(event);
        for(var s:subscriptions){
            if(!s.asset().equals(event.asset()) || !s.event().equals(event.quality())) continue;
            if(s.filter()!=null && !s.filter().equals(event.label())) continue;
            rows.add(new Historian.Row(event.team(),"NOTICE",event.asset(),event.property(),event.time(),
                event.value(),event.quality(),event.unit(),event.label(),s.name(),event.actor(),null));
        }
    }
}
