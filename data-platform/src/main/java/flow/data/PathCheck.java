package flow.data;

import com.fasterxml.jackson.databind.JsonNode;
import java.sql.SQLException;
import java.util.*;


final class PathCheck {
    record Observation(long received,long timestamp,String tag,JsonNode value,String quality) {}
    record Result(String source,boolean enabled,String mqtt,long checkedAt,long received,
                  long timestamp,String tag,String quality,boolean stale,String engine,String database) {}
    private final Map<ModelStore.Route,Observation> recent = new LinkedHashMap<>();

    synchronized void observe(ModelStore.Route route,IndustrialMqtt.Payload body) {
        var point=body.points().getFirst();
        recent.remove(route);
        recent.put(route,new Observation(System.currentTimeMillis(),body.timestamp(),point.tag(),
                point.value(),point.quality().name()));
        if(recent.size()>4096) recent.remove(recent.keySet().iterator().next());
    }

    Result inspect(String team,ModelStore.Source source,String mqtt,TagEngine tags,ModelStore store) {
        Observation o;
        synchronized(this){o=recent.get(new ModelStore.Route(team,source.id()));}
        long now=System.currentTimeMillis();
        if(o==null) return new Result(source.id(),source.enabled(),mqtt,now,0,0,null,null,false,"UNKNOWN","UNKNOWN");
        var latest=tags.read(new TagEngine.Key(team,source.id(),o.tag()));
        String engine=latest==null || latest.timestamp()<o.timestamp() ? "PENDING" :
                latest.timestamp()>o.timestamp() ? "NEWER" :
                latest.value().equals(o.value()) && latest.quality().name().equals(o.quality()) ? "MATCH" : "CONFLICT";
        String database;
        try(var c=store.connect();var q=c.prepareStatement("""
                SELECT bool_or(payload->'value' = ?::jsonb AND payload->>'quality' = ?)
                FROM flow_industrial.history
                WHERE team=? AND kind='TAG' AND asset=? AND property=? AND taken=?
                """)){
            q.setQueryTimeout(3);
            q.setString(1,o.value().toString());
            q.setString(2,o.quality());
            q.setString(3,team);
            q.setString(4,source.id());
            q.setString(5,o.tag());
            q.setLong(6,o.timestamp());
            try(var rs=q.executeQuery()){
                rs.next();
                database=rs.getBoolean(1) ? "MATCH" : rs.wasNull() ? "NOT_FOUND" : "CONFLICT";
            }
        }catch(SQLException e){database="ERROR";}
        return new Result(source.id(),source.enabled(),mqtt,now,o.received(),o.timestamp(),o.tag(),o.quality(),
                now-o.timestamp()>source.staleMs() || now-o.received()>source.staleMs(),engine,database);
    }
}
