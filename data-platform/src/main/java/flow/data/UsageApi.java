package flow.data;

import java.math.*;
import java.sql.*;
import java.time.*;
import java.util.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.http.HttpStatus;

@RestController
final class UsageApi {
    static final ZoneId KST=ZoneId.of("Asia/Seoul");
    private final ModelStore store;
    UsageApi(ModelStore store){this.store=store;}

    static void install(Statement st) throws SQLException {
        st.execute("""
            CREATE TABLE IF NOT EXISTS flow_industrial.point_usage(
              team text,minute timestamptz,source text,points bigint NOT NULL,
              PRIMARY KEY(team,minute,source));
            CREATE TABLE IF NOT EXISTS flow_industrial.usage_rates(
              version bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
              team text NOT NULL,effective date NOT NULL,agent bigint NOT NULL CHECK(agent>=0),
              points bigint NOT NULL CHECK(points>=0),actor text NOT NULL,changed timestamptz DEFAULT now())
            """);
    }

    record Key(String team,String source){}
    // PostgreSQL reports 0 for a duplicate suppressed by the history insert.
    static void record(Connection db,List<Historian.Row> rows,int[] inserted)throws SQLException {
        var totals=new HashMap<Key,Long>();
        for(int i=0;i<rows.size();i++){
            var row=rows.get(i);
            if(!"TAG".equals(row.kind()) || inserted[i]==0)continue;
            if(inserted[i]!=1)throw new SQLException("Unknown history insert count");
            totals.merge(new Key(row.team(),row.asset()),1L,Long::sum);
        }
        if(totals.isEmpty())return;
        try(var q=db.prepareStatement("""
            INSERT INTO flow_industrial.point_usage AS u(team,minute,source,points)
            VALUES (?,date_trunc('minute',now()),?,?)
            ON CONFLICT(team,minute,source) DO UPDATE SET points=u.points+excluded.points
            """)){
            for(var e:totals.entrySet()){
                q.setString(1,e.getKey().team());q.setString(2,e.getKey().source());
                q.setLong(3,e.getValue());q.addBatch();
            }
            q.executeBatch();
        }
    }

    record Span(String id,String name,String first,String last,boolean active){}
    record Request(String action,String team,String month,List<Span> agents,Long agentRate,Long pointRate,Long version,String actor){}
    record Rates(long agent,long points,long version){}
    record Device(String id,String name,int days,boolean active){}
    record Source(String id,String name,long points){}
    record Report(String month,boolean current,Rates rates,List<Device> devices,List<Source> sources,
                  long[] daily,long[] activeDaily,long days,long points,long agentCost,long pointCost,long total,
                  long forecast,long lastMinute,long peakMinute){}
    static long charge(long units,long price,long divisor){
        return BigDecimal.valueOf(units).multiply(BigDecimal.valueOf(price))
            .divide(BigDecimal.valueOf(divisor),0,RoundingMode.HALF_UP).longValueExact();
    }
    static Rates rates(Connection c,String team,LocalDate first)throws SQLException{
        try(var q=c.prepareStatement("""
            SELECT agent,points,version FROM flow_industrial.usage_rates
            WHERE team=? AND effective<=? ORDER BY effective DESC,version DESC LIMIT 1
            """)){
            q.setString(1,team);q.setObject(2,first);
            try(var rs=q.executeQuery()){
                return rs.next()?new Rates(rs.getLong(1),rs.getLong(2),rs.getLong(3)):new Rates(30000,100,0);
            }
        }
    }
    static List<Device> devices(List<Span> spans,YearMonth month,long[] activeDaily,boolean current){
        var days=new LinkedHashMap<String,BitSet>();
        var latest=new HashMap<String,Span>();
        for(var span:spans){
            var set=days.computeIfAbsent(span.id(),k->new BitSet());
            latest.put(span.id(),span);
            var from=LocalDate.parse(span.first());
            var to=LocalDate.parse(span.last());
            if(!to.isBefore(from))set.set(from.getDayOfMonth()-1,to.getDayOfMonth());
        }
        var rows=new ArrayList<Device>();
        days.forEach((id,set)->{
            var s=latest.get(id);
            set.stream().forEach(i->activeDaily[i]++);
            rows.add(new Device(id,s.name(),set.cardinality(),current&&s.active()));
        });
        return rows;
    }
    @PostMapping("/internal/v1/usage")
    Report usage(@RequestBody Request r)throws SQLException{
        if(!store.configured())throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE);
        var now=ZonedDateTime.now(KST);
        var month=YearMonth.parse(r.month());
        var current=month.equals(YearMonth.from(now));
        var first=month.atDay(1);
        int length=month.lengthOfMonth();
        long[] daily=new long[length],activeDaily=new long[length];
        var devices=devices(r.agents(),month,activeDaily,current);
        long days=Arrays.stream(activeDaily).sum();
        var counts=new TreeMap<String,Long>();
        var names=new HashMap<String,String>();
        for(var s:store.get(r.team()).sources())names.put(s.id(),s.name());
        long peak=0,last=0;
        Rates price;
        try(var c=store.connect()){
            c.setAutoCommit(false);
            if("rates".equals(r.action())){
                if(!current||r.agentRate()==null||r.pointRate()==null||r.agentRate()<0||r.pointRate()<0)
                    throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
                try(var lock=c.createStatement()){lock.execute("SELECT pg_advisory_xact_lock(115168)");}
                if(!Objects.equals(r.version(),rates(c,r.team(),first).version()))
                    throw new ResponseStatusException(HttpStatus.CONFLICT);
                try(var q=c.prepareStatement("""
                    INSERT INTO flow_industrial.usage_rates(team,effective,agent,points,actor) VALUES (?,?,?,?,?)
                    """)){
                    q.setString(1,r.team());q.setObject(2,first);q.setLong(3,r.agentRate());
                    q.setLong(4,r.pointRate());q.setString(5,r.actor());q.executeUpdate();
                }
            }
            price=rates(c,r.team(),first);
            try(var q=c.prepareStatement("""
                SELECT extract(day from minute AT TIME ZONE 'Asia/Seoul')::int,source,sum(points),
                       max(per_minute),max(per_minute) FILTER(WHERE minute=date_trunc('minute',now())-interval '1 minute')
                FROM (SELECT *,sum(points) OVER(PARTITION BY minute) AS per_minute
                      FROM flow_industrial.point_usage WHERE team=? AND minute>=? AND minute<?) u
                GROUP BY 1,2
                """)){
                q.setString(1,r.team());q.setObject(2,first.atStartOfDay(KST).toOffsetDateTime());
                q.setObject(3,first.plusMonths(1).atStartOfDay(KST).toOffsetDateTime());
                try(var rs=q.executeQuery()){
                    while(rs.next()){
                        daily[rs.getInt(1)-1]+=rs.getLong(3);
                        counts.merge(rs.getString(2),rs.getLong(3),Long::sum);
                        peak=Math.max(peak,rs.getLong(4));last=Math.max(last,rs.getLong(5));
                    }
                }
            }
            c.commit();
        }
        var sources=counts.entrySet().stream().map(e->new Source(e.getKey(),
            names.getOrDefault(e.getKey(),e.getKey()),e.getValue())).toList();
        long points=Arrays.stream(daily).sum();
        long agentCost=charge(days,price.agent(),length),pointCost=charge(points,price.points(),1000000);
        long total=Math.addExact(agentCost,pointCost),forecast=total;
        if(current){
            long remaining=length-now.getDayOfMonth();
            long expected=days+remaining*devices.stream().filter(Device::active).count();
            long elapsed=Math.max(60,Duration.between(first.atStartOfDay(KST),now).getSeconds());
            forecast=charge(expected,price.agent(),length)+charge(charge(points,length*86400L,elapsed),price.points(),1000000);
        }
        return new Report(r.month(),current,price,devices,sources,daily,activeDaily,days,points,agentCost,pointCost,total,forecast,last,peak);
    }
}
