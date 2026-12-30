package flow.data;

import java.sql.*;
import java.util.*;
import org.springframework.stereotype.Component;

@Component
final class IndustrialAccess {
    static final class Denied extends RuntimeException {}
    record Entry(long id,long time,String actor,String action,String asset,String target,boolean allowed){}
    private final ModelStore store;
    IndustrialAccess(ModelStore store) throws SQLException {
        this.store=store;
        if(!store.configured())return;
        try(var c=store.connect();var st=c.createStatement()){
            st.execute("""
                CREATE TABLE IF NOT EXISTS flow_industrial.access_log(
                id bigserial PRIMARY KEY,team text NOT NULL,stamp bigint NOT NULL,actor text NOT NULL,
                action text NOT NULL,asset text,target text,allowed boolean NOT NULL)
                """);
            st.execute("CREATE INDEX IF NOT EXISTS access_recent ON flow_industrial.access_log(team,id DESC)");
            st.execute("""
                CREATE OR REPLACE FUNCTION flow_industrial.guard_log() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN RAISE EXCEPTION 'Append only'; END; $$;
                CREATE OR REPLACE TRIGGER access_append_only BEFORE UPDATE OR DELETE OR TRUNCATE
                ON flow_industrial.access_log FOR EACH STATEMENT EXECUTE FUNCTION flow_industrial.guard_log()
                """);
        }
    }
    List<Entry> recent(String team) throws SQLException {
        var entries=new ArrayList<Entry>();
        try(var c=store.connect();var q=c.prepareStatement("SELECT * FROM flow_industrial.access_log WHERE team=? ORDER BY id DESC LIMIT 100")){
            q.setString(1,team);
            try(var rs=q.executeQuery()){
                while(rs.next())entries.add(new Entry(rs.getLong("id"),rs.getLong("stamp"),rs.getString("actor"),
                    rs.getString("action"),rs.getString("asset"),rs.getString("target"),rs.getBoolean("allowed")));
            }
        }
        return entries;
    }

    void check(ModelsApi.Request r,ModelStore.Model m,String asset) throws SQLException {
        boolean external=Boolean.TRUE.equals(r.external());
        if(!external && Set.of("boardPreview","boardLive","boardList","view","calls","accessLog","discover","versions","version","history","aggregate").contains(r.action()))return;
        String scope=r.scope();
        boolean allowed=!external || Set.of("assets","history","aggregate","calls","remote").contains(r.action());
        if(r.unsPath()!=null){
            allowed &= scope==null || scope.equals(asset);
        }else if("remote".equals(r.action()) || "invoke".equals(r.action())){
            asset=m.catalog().services().stream().filter(s->s.name().equals(r.name()))
                .map(Catalog.Service::asset).findFirst().orElse(null);
            allowed &= !external || Boolean.TRUE.equals(r.canInvoke());
            if(scope!=null)allowed &= scope.equals(asset);
        } else if(scope!=null){
            allowed &= (asset==null || asset.isEmpty() || asset.equals(scope)) && !"TAG".equals(r.kind());
            if(asset==null || asset.isEmpty())asset=scope;
        }
        if(r.service()!=null)asset=r.service().asset();
        if(r.formula()!=null)asset=r.formula().asset();
        try(var c=store.connect();var q=c.prepareStatement("""
            INSERT INTO flow_industrial.access_log(team,stamp,actor,action,asset,target,allowed) VALUES(?,?,?,?,?,?,?)
            """)){
            q.setString(1,r.team()); q.setLong(2,System.currentTimeMillis());
            q.setString(3,Objects.toString(r.actor(),"internal")); q.setString(4,r.action());
            q.setString(5,asset); q.setString(6,r.unsPath()!=null?r.unsPath():r.boardId()!=null?r.boardId():r.name()!=null?r.name():r.property());
            q.setBoolean(7,allowed);q.executeUpdate();
        }
        if(!allowed)throw new Denied();
    }
}
