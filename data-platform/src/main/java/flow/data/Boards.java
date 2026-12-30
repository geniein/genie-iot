package flow.data;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.sql.*;
import java.util.*;
import org.springframework.stereotype.Component;
import static flow.data.ModelsApi.require;
import static flow.data.ModelStore.*;

@Component
final class Boards {
    record Widget(String type,String title,String asset,String property,String source,
                  Integer span,Double min,Double max,Double argument,String color) {}
    record Layout(String title,String audience,List<Widget> widgets){}
    record Board(String id,long revision,Layout draft,Layout published){}
    record Point(long time,Object value,String quality,String label){}
    record Tile(String quality,Object value,String unit,long time,List<Point> points,int active){}
    private final ModelStore store;
    private final ObjectMapper json;
    private final TagEngine tags;
    private final Monitoring monitor;

    Boards(ModelStore store,ObjectMapper json,TagEngine tags,Monitoring monitor) throws Exception{
        this.store=store;
        this.json=json;
        this.tags=tags;
        this.monitor=monitor;
        if(!store.configured())return;
        try(var c=store.connect();var st=c.createStatement()){
            st.execute("""
                CREATE TABLE IF NOT EXISTS flow_industrial.boards(
                team text NOT NULL, id uuid NOT NULL, revision bigint NOT NULL,
                draft jsonb NOT NULL, published jsonb, PRIMARY KEY(team,id))
                """);
        }
    }
    private static boolean visible(Layout layout,String role){
        return layout!=null && ("admin".equals(role) || "TEAM".equals(layout.audience()) ||
            ("OPS".equals(layout.audience()) && "operator".equals(role)));
    }
    private static boolean service(Model model,Widget w){
        return model.catalog().services().stream().anyMatch(s->"REMOTE".equals(s.operation()) &&
            s.asset().equals(w.asset()) && s.name().equals(w.property()) && s.source().equals(w.source()));
    }
    // Empty asset denotes either an unconnected draft or a direct source/tag pair.
    private static boolean raw(Widget w){return w.asset().isEmpty() && w.source()!=null;}
    private static boolean numeric(Widget w){return Set.of("GAUGE","TREND").contains(w.type());}
    private void validate(String team,Model model,Layout layout,boolean publishing){
        require(layout!=null && layout.title()!=null && !layout.title().isBlank() && layout.title().length()<=80);
        require(layout.audience()!=null && Set.of("PRIVATE","OPS","TEAM").contains(layout.audience()));
        require(layout.widgets()!=null && !layout.widgets().isEmpty() && layout.widgets().size()<=24);
        var index=store.signals;
        if(index.revisions.get(team)!=(model.revision()==0?null:model))throw new Conflict();
        for(var w:layout.widgets()){
            require(w!=null && w.type()!=null && Set.of("VALUE","GAUGE","TREND","STATE","EVENT","CONTROL").contains(w.type()));
            require(w.title()!=null && !w.title().isBlank() && w.title().length()<=64);
            require(w.span()!=null && w.span()>=1 && w.span()<=3);
            require(w.color()!=null && Set.of("teal","blue","orange","violet").contains(w.color()));
            require(w.asset()!=null && w.property()!=null);
            if("GAUGE".equals(w.type()))require(w.min()!=null && w.max()!=null && w.min()<w.max() &&
                Double.isFinite(w.max()-w.min()));
            if("CONTROL".equals(w.type()))require(w.argument()!=null && Double.isFinite(w.argument()));
            if(w.asset().isEmpty()){
                if(!raw(w)){
                    require(!publishing && w.property().isEmpty());
                    continue;
                }
                require(!Set.of("EVENT","CONTROL").contains(w.type()));
                require(model.sources().stream().anyMatch(s->s.id().equals(w.source())));
                var sample=tags.read(new TagEngine.Key(team,w.source(),w.property()));
                require(sample!=null && (!numeric(w)||sample.value().isNumber()));
            }else if("CONTROL".equals(w.type())){
                require(service(model,w));
            }else{
                var sig=index.signals.get(new Signals.Id(team,w.asset(),w.property()));
                require(sig!=null && w.source()==null);
                if(numeric(w))require(sig.plan()!=null || sig.field().type()==Kind.NUMBER);
            }
        }
    }
    private Tile tile(Connection c,String team,Model model,Signals index,Widget w,Map<String,Alarm.State> states) throws Exception{
        if(w.asset().isEmpty()&&!raw(w))return new Tile("UNBOUND",null,"",0,List.of(),0);
        if("CONTROL".equals(w.type())){
            boolean enabled=service(model,w) && model.sources().stream().anyMatch(s->s.id().equals(w.source()) && s.enabled());
            return new Tile(enabled?"READY":"DISABLED",null,"",0,List.of(),0);
        }
        var id=new Signals.Id(team,w.asset(),w.property());
        var signal=index.signals.get(id);
        Signals.Value current;
        String unit="";
        if(raw(w)){
            var source=model.sources().stream().filter(s->s.id().equals(w.source())).findFirst().orElse(null);
            if(source==null || !source.enabled())return new Tile("DISABLED",null,"",0,List.of(),0);
            var sample=tags.read(new TagEngine.Key(team,source.id(),w.property()));
            if(sample==null)current=new Signals.Value(null,"WAITING",0);
            else if(numeric(w)&&!sample.value().isNumber())current=new Signals.Value(null,"TYPE_ERROR",sample.timestamp());
            else current=new Signals.Value(sample.value(),System.currentTimeMillis()-sample.timestamp()>source.staleMs()
                ?"STALE":sample.quality().name(),sample.timestamp());
        }else{
            if(signal==null)return new Tile("UNBOUND",null,"",0,List.of(),0);
            current=signal.read(tags);
            unit=signal.unit();
        }
        boolean events="EVENT".equals(w.type());
        var points=new ArrayList<Point>();
        if(events || "TREND".equals(w.type())){
            try(var q=c.prepareStatement("""
                SELECT payload FROM flow_industrial.history
                WHERE team=? AND kind=? AND asset=? AND property=? AND taken>=?
                ORDER BY taken DESC,seq DESC LIMIT ?
                """)){
                q.setQueryTimeout(3);
                q.setString(1,team); q.setString(2,events?"EVENT":raw(w)?"TAG":"PROPERTY");
                q.setString(3,raw(w)?w.source():w.asset()); q.setString(4,w.property());
                q.setLong(5,System.currentTimeMillis()-(events?86400000:3600000));
                q.setInt(6,events?5:120);
                try(var rs=q.executeQuery()){
                    while(rs.next()){
                        var row=json.readValue(rs.getString(1),Historian.Row.class);
                        points.add(new Point(row.time(),row.value(),row.quality(),row.label()));
                    }
                }
            }
        }
        int active=0;
        for(var rule:index.rules.getOrDefault(id,List.of()))
            if(states.getOrDefault(rule.id(),Alarm.State.initial()).raised()>0)active++;
        return new Tile(current.quality(),current.value(),unit,current.time(),points,active);
    }

    private Board read(ResultSet rs,boolean admin) throws Exception {
        var pub=rs.getString("published");
        return new Board(rs.getString("id"),rs.getLong("revision"),
            admin?json.readValue(rs.getString("draft"),Layout.class):null,
            pub==null?null:json.readValue(pub,Layout.class));
    }

    private Object render(Connection c,String team,Model model,Layout layout) throws Exception {
        var index=store.signals;
        if(index.revisions.get(team)!=(model.revision()==0?null:model))throw new Conflict();
        var states=monitor.current(model);
        var tiles=new ArrayList<Tile>();
        for(var w:layout.widgets())tiles.add(tile(c,team,model,index,w,states));
        var allPaths=Namespace.paths(model);
        var paths=new HashMap<String,String>();
        for(var w:layout.widgets()) paths.put(w.asset(),allPaths.getOrDefault(w.asset(),w.asset()));
        return Map.of("layout",layout,"tiles",tiles,"revision",model.revision(),"time",System.currentTimeMillis(),"paths",paths);
    }

    Object handle(ModelsApi.Request r,Model model) throws Exception {
        String team=r.team(),role=r.boardRole();
        boolean admin="admin".equals(role);
        if(!admin && !Set.of("boardList","boardLive").contains(r.action()))throw new IndustrialAccess.Denied();
        try(var c=store.connect()){
            if("boardPreview".equals(r.action())){
                validate(team,model,r.layout(),false);
                return render(c,team,model,r.layout());
            }
            if("boardList".equals(r.action())){
                var result=new ArrayList<Board>();
                try(var q=c.prepareStatement("SELECT * FROM flow_industrial.boards WHERE team=? ORDER BY id")){
                    q.setString(1,team);
                    try(var rs=q.executeQuery()){
                        while(rs.next()){
                            var b=read(rs,admin);
                            if(admin || visible(b.published(),role))result.add(b);
                        }
                    }
                }
                return result;
            }
            if("boardSave".equals(r.action()) && r.boardId()==null){
                validate(team,model,r.layout(),false);
                try(var q=c.prepareStatement("INSERT INTO flow_industrial.boards(team,id,revision,draft) VALUES(?,?,1,?::jsonb) RETURNING *")){
                    q.setString(1,team);q.setObject(2,UUID.randomUUID());q.setString(3,json.writeValueAsString(r.layout()));
                    try(var rs=q.executeQuery()){rs.next();return read(rs,true);}
                }
            }
            require(r.boardId()!=null);
            UUID id=UUID.fromString(r.boardId());
            Board b;
            try(var q=c.prepareStatement("SELECT * FROM flow_industrial.boards WHERE team=? AND id=?")){
                q.setString(1,team);q.setObject(2,id);
                try(var rs=q.executeQuery()){
                    if(!rs.next())throw new IndustrialAccess.Denied();
                    b=read(rs,admin);
                }
            }
            if("boardLive".equals(r.action())){
                if(!visible(b.published(),role))throw new IndustrialAccess.Denied();
                return render(c,team,model,b.published());
            }
            if(r.boardRevision()==null || b.revision()!=r.boardRevision())throw new Conflict();
            String change=switch(r.action()){
                case "boardSave" -> { validate(team,model,r.layout(),false); yield "draft=?::jsonb"; }
                case "boardPublish" -> { validate(team,model,b.draft(),true); yield "published=draft"; }
                case "boardWithdraw" -> "published=NULL";
                case "boardDelete" -> "";
                default -> throw new IllegalArgumentException();
            };
            var sql=change.isEmpty()?"DELETE FROM flow_industrial.boards":"UPDATE flow_industrial.boards SET revision=revision+1,"+change;
            try(var q=c.prepareStatement(sql+" WHERE team=? AND id=? AND revision=? RETURNING *")){
                int i=1;
                if("boardSave".equals(r.action()))q.setString(i++,json.writeValueAsString(r.layout()));
                q.setString(i++,team);q.setObject(i++,id);q.setLong(i,b.revision());
                try(var rs=q.executeQuery()){
                    if(!rs.next())throw new Conflict();
                    return change.isEmpty()?Map.of("deleted",true):read(rs,true);
                }
            }
        }
    }
}
