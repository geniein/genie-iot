package flow.data;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.file.*;
import java.sql.*;
import java.math.BigDecimal;
import java.util.*;
import org.springframework.stereotype.Component;

@Component
final class ModelStore {
    record Route(String team, String id) {}
    record Source(String id, String name, long staleMs, boolean enabled) {
        String topic() { return "flow/v1/" + id + "/telemetry"; }
    }
    enum Kind { NUMBER, BOOLEAN, TEXT }
    record Field(String name, Kind type, String unit) {}
    record Template(String name, List<Field> fields,String parent,List<String> shapes,List<Field> local) {
        Template(String name,List<Field> fields){this(name,fields,null,List.of(),fields);}
        Template {
            if(local==null) local=fields;
            if(shapes==null) shapes=List.of();
        }
    }
    record Asset(String name,String template,String uid,String label,String folder) {
        Asset(String name,String template){this(name,template,UUID.randomUUID().toString(),name,"");}
        Asset {
            if(label==null) label=name;
            if(folder==null) folder="";
        }
    }
    private Model decode(String team,String json) throws Exception {
        var m=mapper.readValue(json,Model.class);
        var assets=m.assets().stream().map(a->a.uid()!=null?a:
            new Asset(a.name(),a.template(),Namespace.legacyId(team,a.name()),a.label(),a.folder())).toList();
        return new Model(m.revision(),m.sources(),m.templates(),assets,m.bindings(),m.formulas(),m.rules(),m.catalog());
    }
    record Binding(String asset, String property, String source, String tag, double scale, double offset, String destination,BigDecimal deadband) {
        Binding(String a,String p,String s,String t,double k,double b,String d){this(a,p,s,t,k,b,d,null);}
    }
    record Model(long revision, List<Source> sources, List<Template> templates,
                 List<Asset> assets, List<Binding> bindings, List<Formula> formulas, List<Alarm.Rule> rules,Catalog catalog) {
        Model(long rev,List<Source> s,List<Template> t,List<Asset> a,List<Binding> b,List<Formula> f,List<Alarm.Rule> r){
            this(rev,s,t,a,b,f,r,Catalog.empty());
        }
        Model(long rev,List<Source> s,List<Template> t,List<Asset> a,List<Binding> b,List<Formula> f) {
            this(rev,s,t,a,b,f,List.of());
        }
        Model { if(catalog==null) catalog=Catalog.empty(); if (rules == null) rules=List.of(); if (formulas == null) formulas = List.of(); }
        static Model empty() { return new Model(0,List.of(),List.of(),List.of(),List.of(),List.of()); }
    }
    static final class Conflict extends RuntimeException {}
    static final class Unconfigured extends RuntimeException {}
    private final String url = System.getenv("FLOW_DATA_JDBC_URL");
    private final Properties props = new Properties();
    private final ObjectMapper mapper;
    private final Map<String, Model> models = new HashMap<>();
    private volatile Map<String,Route> routes = Map.of();

    ModelStore(ObjectMapper mapper) throws Exception {
        this.mapper = mapper;
        if (!configured()) return;
        if (!url.startsWith("jdbc:postgresql://")) throw new IllegalArgumentException("PostgreSQL JDBC URL required");
        props.setProperty("user", System.getenv().getOrDefault("FLOW_DATA_DB_USER", "flow"));
        props.setProperty("password", Files.readString(Path.of(System.getenv("FLOW_DATA_DB_PASSWORD_FILE"))).strip());
        props.setProperty("connectTimeout", "3");
        props.setProperty("socketTimeout", "5");
        try (var conn = connect(); var st = conn.createStatement()) {
            st.execute("CREATE SCHEMA IF NOT EXISTS flow_industrial");
            st.execute("CREATE TABLE IF NOT EXISTS flow_industrial.models (team text PRIMARY KEY, revision bigint NOT NULL, config jsonb NOT NULL)");
            st.execute("CREATE TABLE IF NOT EXISTS flow_industrial.model_versions (team text,revision bigint,config jsonb NOT NULL,actor text,created timestamptz DEFAULT now(), PRIMARY KEY(team,revision))");
            st.execute("INSERT INTO flow_industrial.model_versions(team,revision,config,actor) SELECT team,revision,config,'import' FROM flow_industrial.models ON CONFLICT DO NOTHING");
            try (var rs = st.executeQuery("SELECT team,config FROM flow_industrial.models")) {
                while (rs.next()) models.put(rs.getString(1),decode(rs.getString(1),rs.getString(2)));
            }
            index();
        }
    }

    boolean configured() { return url != null && !url.isBlank(); }
    volatile Signals signals = new Signals(Map.of());
    Connection connect() throws SQLException { return DriverManager.getConnection(url, props); }
    record Output(Binding binding, Field field, long staleMs) {}
    private volatile Map<TagEngine.Key,List<Output>> outputs = Map.of();
    List<Output> outputs(TagEngine.Key key) { return outputs.getOrDefault(key,List.of()); }
    private volatile Map<TagEngine.Key,List<Formula.Plan>> calculations = Map.of();
    List<Formula.Plan> calculations(TagEngine.Key key) { return calculations.getOrDefault(key,List.of()); }
    private void index() {
        var compiled=new Signals(models);
        var dependencies = new HashMap<TagEngine.Key,List<Formula.Plan>>();
        var next = new HashMap<String,Route>();
        models.forEach((team, model) -> model.sources().stream().filter(Source::enabled)
                .forEach(s -> next.put(s.topic(), new Route(team, s.id()))));
        var subscriptions = new HashMap<TagEngine.Key,List<Output>>();
        models.forEach((team,model) -> {
            var enabled = new HashMap<String,Source>();
            model.sources().stream().filter(Source::enabled).forEach(s -> enabled.put(s.id(),s));
            for (Formula formula : model.formulas()) {
                if (!enabled.containsKey(formula.destination())) continue;
                var plan = compiled.signals.get(new Signals.Id(team,formula.asset(),formula.property())).plan();
                if (plan.operands().stream().anyMatch(o -> !o.source().enabled())) continue;
                for (var operand : plan.operands())
                    dependencies.computeIfAbsent(operand.key(),k -> new ArrayList<>()).add(plan);
            }
            var templates = new HashMap<String,Template>();
            model.templates().forEach(t -> templates.put(t.name(),t));
            var assets = new HashMap<String,Template>();
            model.assets().forEach(a -> assets.put(a.name(),templates.get(a.template())));
            for (Binding b : model.bindings()) {
                if (!enabled.containsKey(b.source()) || !enabled.containsKey(b.destination())) continue;
                var field = assets.get(b.asset()).fields().stream()
                        .filter(f -> f.name().equals(b.property())).findFirst().orElseThrow();
                var key = new TagEngine.Key(team,b.source(),b.tag());
                subscriptions.computeIfAbsent(key,k -> new ArrayList<>())
                        .add(new Output(b,field,enabled.get(b.source()).staleMs()));
            }
        });
        signals = compiled;
        calculations = Map.copyOf(dependencies);
        outputs = Map.copyOf(subscriptions);
        routes = Map.copyOf(next);
    }
    Route route(String topic) { return routes.get(topic); }

    synchronized Model get(String team) {
        if (!configured()) throw new Unconfigured();
        TagEngine.validate(team);
        return models.getOrDefault(team, Model.empty());
    }

    record Version(long revision,String actor,long created) {}
    List<Version> versions(String team,Long before) throws SQLException {
        var result=new ArrayList<Version>();
        try(var c=connect();var q=c.prepareStatement("SELECT revision,actor,created FROM flow_industrial.model_versions WHERE team=? AND revision<? ORDER BY revision DESC LIMIT 50")){
            q.setString(1,team);
            q.setLong(2,before==null?Long.MAX_VALUE:before);
            try(var rs=q.executeQuery()){
                while(rs.next()) result.add(new Version(rs.getLong(1),rs.getString(2),rs.getTimestamp(3).getTime()));
            }
        }
        return result;
    }
    Model version(String team,Long revision) throws Exception {
        ModelsApi.require(revision!=null);
        try(var c=connect();var q=c.prepareStatement("SELECT config FROM flow_industrial.model_versions WHERE team=? AND revision=?")){
            q.setString(1,team);
            q.setLong(2,revision);
            try(var rs=q.executeQuery()){
                ModelsApi.require(rs.next());
                return decode(team,rs.getString(1));
            }
        }
    }

    synchronized Model save(String team, Model next,String actor) throws Exception {
        var current = get(team);
        if (next.revision() != current.revision() + 1) throw new Conflict();
        next.catalog().validate(current,next);
        Namespace.paths(next);
        for (var rule : next.rules()) rule.validate(next);
        for (var formula : next.formulas()) formula.compile(team,next);
        String sql = current.revision() == 0
                ? "INSERT INTO flow_industrial.models (revision,config,team) VALUES (?,?::jsonb,?) ON CONFLICT DO NOTHING"
                : "UPDATE flow_industrial.models SET revision=?,config=?::jsonb WHERE team=? AND revision=?";
        try (var conn = connect(); var st = conn.prepareStatement(sql)) {
            conn.setAutoCommit(false);
            st.setLong(1,next.revision());
            st.setString(2,mapper.writeValueAsString(next));
            st.setString(3,team);
            if (current.revision() > 0) st.setLong(4,current.revision());
            if (st.executeUpdate() != 1) throw new Conflict();
            try(var q=conn.prepareStatement("INSERT INTO flow_industrial.model_versions(team,revision,config,actor) SELECT team,revision,config,? FROM flow_industrial.models WHERE team=?")){
                q.setString(1,actor);
                q.setString(2,team);
                q.executeUpdate();
            }
            conn.commit();
        }
        models.put(team,next);
        index();
        return next;
    }
}
