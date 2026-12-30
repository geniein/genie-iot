package flow.data;

import com.fasterxml.jackson.databind.*;
import java.util.*;
import java.sql.*;
import org.springframework.stereotype.Component;
import static flow.data.ModelsApi.require;

@Component
final class RemoteCalls {
    record Request(String id,String asset,String service,double argument,long expires) {}
    record Reply(String id,Boolean ok,JsonNode value) {}
    record Call(String requestId,String asset,String service,String source,double argument,
                String actor,long created,long expires,String status,JsonNode result,Long finished) {}
    private final ModelStore store;
    private final ObjectMapper json;
    private final Historian history;
    RemoteCalls(ModelStore store,ObjectMapper json,Historian history) throws SQLException {
        this.history=history;
        this.store=store;
        this.json=json;
        if(!store.configured())return;
        try(var c=store.connect();var st=c.createStatement()){
            st.execute("""
                CREATE TABLE IF NOT EXISTS flow_industrial.calls(
                team text NOT NULL, request_id uuid NOT NULL, wire_id uuid UNIQUE NOT NULL,
                asset text NOT NULL, service text NOT NULL, source text NOT NULL,
                argument double precision NOT NULL, actor text NOT NULL, created bigint NOT NULL,
                expires bigint NOT NULL, status text NOT NULL, result jsonb, finished bigint,
                PRIMARY KEY(team,request_id))
                """);
            st.execute("CREATE INDEX IF NOT EXISTS calls_recent ON flow_industrial.calls(team,created DESC)");
        }
    }

    List<Call> list(String team,String id,String scope) throws Exception {
        var calls=new ArrayList<Call>();
        try(var c=store.connect();var q=c.prepareStatement("SELECT * FROM flow_industrial.calls WHERE team=?"+
                (id==null?"":" AND request_id=?")+(scope==null?"":" AND asset=?")+" ORDER BY created DESC LIMIT 50")){
            q.setString(1,team);
            if(scope!=null)q.setString(id==null?2:3,scope);
            if(id!=null)q.setObject(2,UUID.fromString(id));
            try(var rs=q.executeQuery()){
                while(rs.next()){
                    String state=rs.getString("status");
                    long expires=rs.getLong("expires");
                    if("PENDING".equals(state) && expires<=System.currentTimeMillis())state="TIMEOUT";
                    String result=rs.getString("result");
                    calls.add(new Call(rs.getString("request_id"),rs.getString("asset"),rs.getString("service"),
                        rs.getString("source"),rs.getDouble("argument"),rs.getString("actor"),rs.getLong("created"),
                        expires,state,result==null?null:json.readTree(result),rs.getObject("finished",Long.class)));
                }
            }
        }
        return calls;
    }

    Call submit(ModelsApi.Request r,Catalog.Service service,IndustrialMqtt mqtt) throws Exception {
        require(r.requestId()!=null && r.argument()!=null && Double.isFinite(r.argument().doubleValue()));
        UUID key=UUID.fromString(r.requestId()), wire=UUID.randomUUID();
        long now=System.currentTimeMillis(), expires=now+15000;
        double input=r.argument().doubleValue();
        boolean inserted;
        try(var c=store.connect();var q=c.prepareStatement("""
            INSERT INTO flow_industrial.calls(team,request_id,wire_id,asset,service,source,argument,actor,created,expires,status)
            VALUES(?,?,?,?,?,?,?,?,?,?,'PENDING') ON CONFLICT(team,request_id) DO NOTHING
            """)){
            q.setString(1,r.team()); q.setObject(2,key); q.setObject(3,wire);
            q.setString(4,service.asset()); q.setString(5,service.name()); q.setString(6,service.source());
            q.setDouble(7,input); q.setString(8,r.actor()); q.setLong(9,now); q.setLong(10,expires);
            inserted=q.executeUpdate()==1;
        }
        if(inserted){
            var request=new Request(wire.toString(),service.asset(),service.name(),input,expires);
            mqtt.dispatch(r.team(),service,request,json.writeValueAsBytes(request));
        }
        var call=list(r.team(),r.requestId(),r.scope()).getFirst();
        if(!call.actor().equals(r.actor()) || !call.service().equals(service.name()) ||
           !call.asset().equals(service.asset()) || !call.source().equals(service.source()) || call.argument()!=input)
            throw new ModelStore.Conflict();
        return call;
    }

    void reply(ModelStore.Route route,byte[] payload) throws Exception {
        require(payload.length<=4096);
        var reply=json.readValue(payload,Reply.class);
        var v=reply.value();
        require(reply.id()!=null && reply.ok()!=null && v!=null && (v.isBoolean() ||
            (v.isTextual() && v.textValue().length()<=512) || (v.isNumber() && Double.isFinite(v.doubleValue()))));
        finish(route.team(),route.id(),reply.id(),reply.ok()?"SUCCEEDED":"FAILED",v);
    }
    void finish(String team,String source,String wire,String status,JsonNode result) throws SQLException {
        try(var c=store.connect();var q=c.prepareStatement("""
            UPDATE flow_industrial.calls SET status=?,result=?::jsonb,finished=?
            WHERE team=? AND source=? AND wire_id=? AND status='PENDING' AND expires>? RETURNING asset,service,actor
            """)){
            long now=System.currentTimeMillis();
            q.setString(1,status); q.setString(2,result==null?null:result.toString()); q.setLong(3,now);
            q.setString(4,team); q.setString(5,source); q.setObject(6,UUID.fromString(wire)); q.setLong(7,now);
            try(var rs=q.executeQuery()){
                if(rs.next() && "SUCCEEDED".equals(status)){
                    var rows=new ArrayList<Historian.Row>();
                    String name=rs.getString("service");
                    store.get(team).catalog().notify(rows,new Historian.Row(team,"SERVICE",rs.getString("asset"),
                        name,now,result,"SERVICE","",wire,name,rs.getString("actor"),null));
                    history.append(rows);
                }
            }
        }
    }
}
