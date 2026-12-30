package flow.data;

import com.fasterxml.jackson.databind.JsonNode;
import java.math.BigDecimal;
import java.util.*;
import static flow.data.ModelStore.*;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/internal/v1")
class ModelsApi {
    record Request(String team, String action, Long revision, String name, String source,
                   Long staleMs, Boolean enabled, String template, List<Field> fields,
                   String asset, String property, String tag, Double scale, Double offset,
                   String query, String after, String destination, Formula formula, Alarm.Rule rule, String ruleId, Long raised,
                   String actor, String kind, Long from, Long until, Long before,String parent,List<String> shapes,Catalog.Link link,
                   Catalog.Service service,Catalog.Subscription subscription,BigDecimal argument,Long version,BigDecimal deadband,Long interval,String requestId,String prefix,List<String> properties,Boolean external,Boolean canInvoke,String scope,
                   String boardRole,String boardId,Long boardRevision,Boards.Layout layout, String batchText,String folder,String unsPath) {}
    record Reading(String property, String state, Object value, long timestamp) {}
    private final ModelStore store;
    private final TagEngine tags;
    private final IndustrialMqtt mqtt;
    private final IngestQueue queue;

    private final Historian history;
    private final Monitoring monitor;
    private final RemoteCalls calls;
    private final IndustrialAccess access;
    private final Boards boards;
    ModelsApi(Boards boards,IndustrialAccess access,RemoteCalls calls,Historian history, Monitoring monitor, ModelStore store, TagEngine tags, IndustrialMqtt mqtt, IngestQueue queue) {
        this.boards=boards;
        this.access=access;
        this.calls=calls;
        this.history=history;
        this.monitor=monitor;
        this.store = store;
        this.tags = tags;
        this.mqtt = mqtt;
        this.queue = queue;
    }

    static void require(boolean ok) {
        if (!ok) throw new IllegalArgumentException();
    }
    static Source source(Model model, String id) {
        return model.sources().stream().filter(s -> s.id().equals(id)).findFirst().orElseThrow(IllegalArgumentException::new);
    }
    private static Template template(Model model, String name) {
        return model.templates().stream().filter(t -> t.name().equals(name)).findFirst().orElseThrow(IllegalArgumentException::new);
    }
    static Template definition(Model model, String asset) {
        var item = model.assets().stream().filter(a -> a.name().equals(asset)).findFirst().orElseThrow(IllegalArgumentException::new);
        return template(model,item.template());
    }
    private static Object convert(Field field, Binding binding, JsonNode value) {
        return switch (field.type()) {
            case NUMBER -> {
                require(value.isNumber());
                BigDecimal n = value.decimalValue().multiply(BigDecimal.valueOf(binding.scale()))
                        .add(BigDecimal.valueOf(binding.offset()));
                require(Double.isFinite(n.doubleValue()));
                yield n;
            }
            case BOOLEAN -> {
                require(value.isBoolean());
                yield value.booleanValue();
            }
            case TEXT -> {
                require(value.isTextual());
                yield value.textValue();
            }
        };
    }

    static Reading evaluate(Field field, Binding b, TagEngine.Sample point, long staleMs) {
        String p = field.name();
            String state = point.quality().name();
            if (point.quality() != TagEngine.Quality.BAD && System.currentTimeMillis()-point.timestamp()>staleMs)
                state = "STALE";
            try {
                return new Reading(p,state,convert(field,b,point.value()),point.timestamp());
            } catch (IllegalArgumentException ex) {
                return new Reading(p,"TYPE_ERROR",null,point.timestamp());
            }
    }

    private List<Reading> readings(String team, Model model, String asset) {
        if (asset == null || asset.isEmpty()) return List.of();
        var index=store.signals;
        if(index.revisions.get(team)!=model)throw new Conflict();
        var results = new ArrayList<Reading>();
        var names=new ArrayList<String>();
        for(var f:definition(model,asset).fields())names.add(f.name());
        for(var f:model.formulas())if(asset.equals(f.asset()))names.add(f.property());
        for(String name:names){
            var signal=index.signals.get(new Signals.Id(team,asset,name));
            if(signal==null)results.add(new Reading(name,"UNBOUND",null,0));
            else{
                var value=signal.read(tags);
                results.add(new Reading(name,value.quality(),value.value(),value.time()));
            }
        }
        return results;
    }

    record Match(String property,String tag,String type) {}
    private List<Match> discover(Request r,Model model){
        var source=source(model,r.source());
        require(source.enabled());
        String prefix=Objects.toString(r.prefix(),"");
        var matches=new ArrayList<Match>();
        for(var field:definition(model,r.asset()).fields()){
            if(model.bindings().stream().anyMatch(b->b.asset().equals(r.asset()) && b.property().equals(field.name()))) continue;
            var tag=prefix+field.name();
            var point=tags.read(new TagEngine.Key(r.team(),source.id(),tag));
            if(point==null || point.quality()!=TagEngine.Quality.GOOD ||
                System.currentTimeMillis()-point.timestamp()>source.staleMs())continue;
            var v=point.value();
            if(switch(field.type()){
                case NUMBER -> v.isNumber();
                case BOOLEAN -> v.isBoolean();
                case TEXT -> v.isTextual();
            })matches.add(new Match(field.name(),tag,field.type().name()));
        }
        return matches;
    }

    @PostMapping("/models")
    Object handle(@RequestBody Request r) throws Exception {
        var model = store.get(r.team());
        require(r.action()!=null);
        if(r.unsPath()!=null){
            require("assets".equals(r.action()) && r.asset()==null && r.property()==null);
            int split=r.unsPath().lastIndexOf('/');
            require(split>0 && split<r.unsPath().length()-1);
            var path=r.unsPath().substring(0,split);
            var property=r.unsPath().substring(split+1);
            var paths=Namespace.paths(model);
            var target=model.assets().stream().filter(a->path.equals(paths.get(a.name()))).findFirst();
            access.check(r,model,target.map(Asset::name).orElse(null));
            var item=target.orElseThrow(IllegalArgumentException::new);
            var reading=readings(r.team(),model,item.name()).stream().filter(x->property.equals(x.property()))
                    .findFirst().orElseThrow(IllegalArgumentException::new);
            return Map.of("revision",model.revision(),"uid",item.uid(),"unsPath",r.unsPath(),"reading",reading);
        }
        access.check(r,model,r.asset());
        if(r.action().startsWith("board"))return boards.handle(r,model);
        if("accessLog".equals(r.action()))return access.recent(r.team());
        String scope=r.scope();
        String asset=scope==null?r.asset():scope;
        if ("unsProfile".equals(r.action())) return Map.of("model",model,"paths",Namespace.paths(model));
        if ("unsPaths".equals(r.action())) return Namespace.paths(model);
        if ("pathCheck".equals(r.action()))
            return mqtt.paths.inspect(r.team(),source(model,r.source()),mqtt.status().state(),tags,store);
        if ("collectionCheck".equals(r.action()))
            return new CollectionCheck().run(r.team(),model,store.signals,tags,mqtt.status(),queue.stats(),history.metrics());
        if ("discover".equals(r.action()))return discover(r,model);
        if ("calls".equals(r.action()))return calls.list(r.team(),r.requestId(),scope);
        if ("assets".equals(r.action()))return Map.of("revision",model.revision(),"assets",model.assets().stream().filter(a->scope==null || a.name().equals(scope)).toList(),
            "services",model.catalog().services().stream().filter(s->scope==null || s.asset().equals(scope)).toList(),
            "readings",readings(r.team(),model,asset));
        if ("aggregate".equals(r.action())) return history.aggregate(r);
        if ("history".equals(r.action())) {
            require(r.kind()!=null);
            return history.query(r.team(),r.kind(),Objects.toString(asset,""),Objects.toString(r.property(),""),
                    r.from()==null?0:r.from(),r.until()==null?Long.MAX_VALUE:r.until(),r.before()==null?Long.MAX_VALUE:r.before());
        }
        if ("view".equals(r.action())) {
            var s = r.source()==null || r.source().isEmpty() ? null : source(model,r.source());
            var page = s == null ? new TagEngine.Page(List.of(),false)
                    : tags.page(r.team(),s.id(),Objects.toString(r.after(),""),Objects.toString(r.query(),""),s.staleMs());
            return Map.of("engine",EngineSupervisor.identity(),"model",model,"page",page,"readings",readings(r.team(),model,r.asset()),
                    "mqtt",mqtt.status(),"queue",queue.stats(),"alarms",monitor.current(model),"metrics",monitor.metrics());
        }
        if ("versions".equals(r.action())) return store.versions(r.team(),r.before());
        if ("version".equals(r.action())) return store.version(r.team(),r.version());
        return mutate(r,model);
    }

    private synchronized Object mutate(Request r,Model model) throws Exception {
        if(store.get(r.team()).revision()!=model.revision()) throw new Conflict();
        if (r.revision()==null || model.revision()!=r.revision()) throw new Conflict();
        if ("ack".equals(r.action())) {
            monitor.acknowledge(r.team(),model,r.ruleId(),r.raised(),r.actor());
            return model;
        }
        var catalog=model.catalog();
        if ("restore".equals(r.action())) {
            var v=store.version(r.team(),r.version());
            require(v.revision()<model.revision() && v.sources().equals(model.sources()));
            synchronized(tags){
                require(monitor.current(model).values().stream().noneMatch(a->a.raised()!=0));
                return store.save(r.team(),new Model(model.revision()+1,v.sources(),v.templates(),v.assets(),
                    v.bindings(),v.formulas(),v.rules(),v.catalog()),r.actor());
            }
        }
        if ("remote".equals(r.action())){
            var service=catalog.services().stream().filter(s->s.name().equals(r.name()) && "REMOTE".equals(s.operation()))
                .findFirst().orElseThrow(IllegalArgumentException::new);
            require(source(model,service.source()).enabled());
            return calls.submit(r,service,mqtt);
        }
        if ("invoke".equals(r.action())){
            var service=catalog.services().stream().filter(x->x.name().equals(r.name())).findFirst()
                .orElseThrow(IllegalArgumentException::new);
            require(!"REMOTE".equals(service.operation()));
            var reading=readings(r.team(),model,service.asset()).stream().filter(x->x.property().equals(service.property()))
                .findFirst().orElseThrow(IllegalArgumentException::new);
            require("GOOD".equals(reading.state()));
            Object result=reading.value();
            if(!"READ".equals(service.operation())){
                require(r.argument()!=null);
                int comparison=((BigDecimal)result).compareTo(r.argument());
                result="ABOVE".equals(service.operation())?comparison>0:comparison<0;
            }
            var rows=new ArrayList<Historian.Row>();
            catalog.notify(rows,new Historian.Row(r.team(),"SERVICE",service.asset(),service.property(),
                System.currentTimeMillis(),result,"SERVICE","",null,service.name(),r.actor(),null));
            history.append(rows);
            return Map.of("result",result,"reading",reading,"revision",model.revision());
        }
        var folders=new ArrayList<>(catalog.folders());
        var links=new ArrayList<>(catalog.links());
        var shapes=new ArrayList<>(catalog.shapes());
        var services=new ArrayList<>(catalog.services());
        var subscriptions=new ArrayList<>(catalog.subscriptions());
        var rules=new ArrayList<>(model.rules());
        var formulas = new ArrayList<>(model.formulas());
        var sources = new ArrayList<>(model.sources());
        var templates = new ArrayList<>(model.templates());
        var assets = new ArrayList<>(model.assets());
        var bindings = new ArrayList<>(model.bindings());
        if (Set.of("source","template","asset","shape").contains(r.action())) TagEngine.validate(r.name());
        switch (r.action()) {
            case "alarm" -> {
                var a=r.rule();
                require(a!=null && rules.stream().noneMatch(x->x.name().equals(a.name())));
                rules.add(new Alarm.Rule(UUID.randomUUID().toString(),a.name(),a.asset(),a.property(),
                        a.direction(),a.threshold(),a.reset(),a.delay(),a.severity()));
            }
            case "removeAlarm" -> {
                var state=monitor.current(model).get(r.ruleId());
                require(state!=null && state.raised()==0);
                require(rules.removeIf(x->x.id().equals(r.ruleId())));
            }
            case "formula","editFormula" -> {
                Formula f = r.formula();
                require(f != null);
                if (f.destination()!=null) require(source(model,f.destination()).enabled());
                boolean found = formulas.removeIf(old -> old.asset().equals(f.asset()) && old.property().equals(f.property()));
                require(found == r.action().equals("editFormula"));
                formulas.add(f);
            }
            case "removeFormula" -> {
                require(formulas.removeIf(f -> f.asset().equals(r.asset()) && f.property().equals(r.property())));
            }
            case "source" -> {
                require(sources.stream().noneMatch(s -> s.name().equals(r.name())));
                require(r.staleMs()!=null && r.staleMs()>=1000 && r.staleMs()<=86400000);
                sources.add(new Source(UUID.randomUUID().toString(),r.name(),r.staleMs(),true));
            }
            case "toggle" -> {
                var s = source(model,r.source());
                require(r.enabled()!=null);
                sources.set(sources.indexOf(s),new Source(s.id(),s.name(),s.staleMs(),r.enabled()));
            }
            case "link" -> {
                require(r.link()!=null && !links.contains(r.link()));
                links.add(r.link());
            }
            case "unlink" -> require(links.remove(r.link()));
            case "shape" -> {
                require(shapes.stream().noneMatch(x->x.name().equals(r.name())));
                shapes.add(new Template(r.name(),r.fields()));
            }
            case "removeShape" -> require(shapes.removeIf(x->x.name().equals(r.name())));
            case "template" -> {
                require(r.fields()!=null);
                templates.add(new Template(r.name(),r.fields(),r.parent(),r.shapes(),r.fields()));
            }
            case "migrate" -> {
                var old=definition(model,r.asset());
                var target=template(model,r.template());
                require(!old.name().equals(target.name()) && target.fields().containsAll(old.fields()));
                assets.replaceAll(a->a.name().equals(r.asset())?new Asset(a.name(),target.name(),a.uid(),a.label(),a.folder()):a);
            }
            case "service" -> {
                require(r.service()!=null && services.stream().noneMatch(x->x.name().equals(r.service().name())));
                services.add(r.service());
            }
            case "removeService" -> require(services.removeIf(x->x.name().equals(r.name())));
            case "subscribe" -> {
                require(r.subscription()!=null && subscriptions.stream().noneMatch(x->x.name().equals(r.subscription().name())));
                subscriptions.add(r.subscription());
            }
            case "unsubscribe" -> require(subscriptions.removeIf(x->x.name().equals(r.name())));
            case "previewAssets", "importAssets" -> {
                var batch = AssetBatch.parse(model, r.batchText());
                if ("previewAssets".equals(r.action())) return batch;
                require(batch.errors().isEmpty());
                for (var row : batch.rows()) {
                    assets.add(new Asset(row.name(), row.template()));
                    if (!row.parent().isEmpty()) links.add(new Catalog.Link(row.name(), row.parent(), "PARENT"));
                }
            }
            case "unsFolder" -> {
                require(!folders.contains(r.folder()));
                Namespace.folder(r.folder(),folders);
            }
            case "unsRemoveFolder" -> {
                require(folders.remove(r.folder()));
                require(folders.stream().noneMatch(f->f.startsWith(r.folder()+"/")));
            }
            case "unsCreate","unsMove" -> {
                if("unsCreate".equals(r.action())) template(model,r.template());
                Namespace.place(r,assets,links,folders);
            }
            case "unsBind" -> {
                var a=assets.stream().filter(x->x.name().equals(r.asset())).findFirst()
                    .orElseThrow(IllegalArgumentException::new);
                require(source(model,r.source()).enabled());
                require(definition(model,a.name()).fields().stream().anyMatch(f->f.name().equals(r.property())));
                require(bindings.stream().noneMatch(b->b.asset().equals(a.name()) && b.property().equals(r.property())));
                String tag="UNS."+Namespace.legacyId(a.uid(),r.property());
                bindings.add(new Binding(a.name(),r.property(),r.source(),tag,1,0,null));
            }
            case "asset" -> {
                require(assets.stream().noneMatch(a -> a.name().equals(r.name())));
                assets.add(new Asset(r.name(),template(model,r.template()).name()));
            }
            case "autoBind" -> {
                require(r.properties()!=null && !r.properties().isEmpty() && r.properties().size()<=100);
                var matches=discover(r,model);
                var wanted=new HashSet<>(r.properties());
                require(wanted.size()==r.properties().size());
                for(var m:matches) if(wanted.remove(m.property()))
                    bindings.add(new Binding(r.asset(),m.property(),r.source(),m.tag(),1,0,null));
                require(wanted.isEmpty());
            }
            case "bind","unbind" -> {
                var field = definition(model,r.asset()).fields().stream().filter(f -> f.name().equals(r.property()))
                        .findFirst().orElseThrow(IllegalArgumentException::new);
                boolean removed = bindings.removeIf(b -> b.asset().equals(r.asset()) && b.property().equals(r.property()));
                if ("unbind".equals(r.action())) { require(removed); break; }
                var s = source(model,r.source());
                TagEngine.validate(r.tag());
                require(s.enabled() && r.scale()!=null && r.offset()!=null &&
                        Double.isFinite(r.scale()) && Double.isFinite(r.offset()));
                require(field.type()==Kind.NUMBER || (r.scale()==1 && r.offset()==0));
                String dest = r.destination();
                if (dest != null) require(source(model,dest).enabled());
                require(r.deadband()==null || r.deadband().signum()==0 ||
                    (field.type()==Kind.NUMBER && r.deadband().signum()>0 && Double.isFinite(r.deadband().doubleValue())));
                var binding = new Binding(r.asset(),r.property(),s.id(),r.tag(),r.scale(),r.offset(),dest,r.deadband());
                var point = tags.read(new TagEngine.Key(r.team(),s.id(),r.tag()));
                if (point!=null) convert(field,binding,point.value());
                bindings.add(binding);
            }
            case "removeAsset" -> {
                require(assets.removeIf(a -> a.name().equals(r.asset())));
                bindings.removeIf(b -> b.asset().equals(r.asset()));
            }
            case "removeTemplate" -> {
                require(assets.stream().noneMatch(a -> a.template().equals(r.template())));
                require(templates.removeIf(t -> t.name().equals(r.template())));
            }
            case "removeSource" -> {
                require(bindings.stream().noneMatch(b -> b.source().equals(r.source()) || b.destination()!=null && b.destination().equals(r.source())));
                require(sources.removeIf(s -> s.id().equals(r.source())));
            }
            default -> throw new IllegalArgumentException();
        }
        var next=new Catalog(links,shapes,services,subscriptions,folders);
        var saved = store.save(r.team(),new Model(model.revision()+1,sources,next.resolve(templates),assets,
            bindings,formulas,rules,next),r.actor());
        if ("removeSource".equals(r.action())) tags.removeSource(r.team(),r.source());
        return saved;
    }

    @ExceptionHandler(IndustrialAccess.Denied.class)
    ResponseEntity<Void> denied(){ return ResponseEntity.status(403).build(); }
    @ExceptionHandler(IllegalArgumentException.class)
    ResponseEntity<Void> invalid() { return ResponseEntity.badRequest().build(); }
    @ExceptionHandler(Historian.StorageFailure.class)
    ResponseEntity<Void> storage() { return ResponseEntity.status(507).build(); }
    @ExceptionHandler(Conflict.class)
    ResponseEntity<Void> conflict() { return ResponseEntity.status(409).build(); }
    @ExceptionHandler(Unconfigured.class)
    ResponseEntity<Void> disabled() { return ResponseEntity.status(503).build(); }
}
