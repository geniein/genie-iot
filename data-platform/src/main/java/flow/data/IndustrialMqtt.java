package flow.data;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.PreDestroy;
import java.net.URI;
import java.nio.file.*;
import java.util.List;
import java.util.concurrent.*;
import java.util.concurrent.atomic.LongAdder;
import org.eclipse.paho.client.mqttv3.*;
import org.eclipse.paho.client.mqttv3.persist.MemoryPersistence;
import org.springframework.stereotype.Component;

@Component
final class IndustrialMqtt {
    private final UnsPublisher uns=new UnsPublisher();
    record Payload(long timestamp, List<TagEngine.Point> points) {}
    record Status(String state, long rejected, long published, long dropped,boolean persistent,long connections,long failures,long retryAt,int awaitingStorage,long storedAcks,long ackFailures,UnsPublisher.Status uns) {}
    record Property(String asset, String property, String unit, String state, Object value,
                    long timestamp, long expires) {}
    record Calculated(String asset, String property, String unit, String state, Object value,
                      long timestamp, long expires, List<Long> times) {}
    private final LongAdder published = new LongAdder(), dropped = new LongAdder();
    private final ThreadPoolExecutor out = new ThreadPoolExecutor(1,1,0,TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(2048),Thread.ofPlatform().name("property-publisher").factory());
    private final LongAdder rejected = new LongAdder();
    private final ScheduledExecutorService retry = Executors.newSingleThreadScheduledExecutor();
    private MqttClient client;
    private volatile boolean ready;
    private volatile long connections,failures,retryAt;
    private int consecutive;
    private final String clientId=System.getenv().getOrDefault("FLOW_DATA_MQTT_CLIENT_ID","");

    private record Receipt(ModelStore.Route source,Payload body,String hash,long expires,boolean submitted) {}
    private final ArrayBlockingQueue<Receipt> receipts=new ArrayBlockingQueue<>(128);
    private final LongAdder storedAcks=new LongAdder(),ackFailures=new LongAdder();
    private final ScheduledExecutorService confirmations=Executors.newSingleThreadScheduledExecutor();

    // A repeated request after a lost response must match every committed value and quality.
    private void confirm(ObjectMapper mapper,IngestQueue queue){
        if(!ready || receipts.isEmpty()) return;
        try(var connection=models.connect();var q=connection.prepareStatement("""
            SELECT p->>'tag', count(h.seq)>0 AS conflict
            FROM jsonb_array_elements(?::jsonb) p
            LEFT JOIN flow_industrial.history h ON h.team=? AND h.kind='TAG' AND h.asset=? AND h.taken=?
              AND h.property=p->>'tag'
            GROUP BY p
            HAVING NOT coalesce(bool_or(h.payload->'value'=p->'value'
              AND h.payload->>'quality'=p->>'quality'),false)
            """)){
            q.setQueryTimeout(3);
            for(int i=Math.min(receipts.size(),32);i>0;i--){
                var item=receipts.remove();
                String base="flow/v1/"+item.source.id()+"/";
                if(System.nanoTime()-item.expires>=0 || !item.source.equals(models.route(base+"telemetry"))){
                    ackFailures.increment();
                    continue;
                }
                q.setString(1,mapper.writeValueAsString(item.body.points()));
                q.setString(2,item.source.team());
                q.setString(3,item.source.id());
                q.setLong(4,item.body.timestamp());
                try(var rs=q.executeQuery()){
                    if(rs.next()){
                        var missing=new java.util.HashSet<String>();
                        do { if(!rs.getBoolean(2)) missing.add(rs.getString(1)); } while(rs.next());
                        if(missing.isEmpty()){ackFailures.increment(); continue;}
                        if(!item.submitted){
                            var source=item.source;
                            queue.submit(new TagEngine.Batch(source.team(),source.id(),item.body.timestamp(),
                                    item.body.points().stream().filter(p->missing.contains(p.tag())).toList()),
                                () -> source.equals(models.route(base+"telemetry")));
                            item=new Receipt(source,item.body,item.hash,item.expires,true);
                        }
                        if(!receipts.offer(item)) ackFailures.increment();
                        continue;
                    }
                }
                client.publish(base+"stored",item.hash.getBytes(java.nio.charset.StandardCharsets.US_ASCII),1,false);
                storedAcks.increment();
            }
        }catch(Exception failure){ackFailures.increment();}
    }
    private final RemoteCalls calls;
    final PathCheck paths = new PathCheck();
    private final ModelStore models;
    IndustrialMqtt(ObjectMapper mapper, ModelStore models, IngestQueue queue, TagEngine tags,RemoteCalls calls) throws Exception {
        this.calls=calls;
        this.models=models;
        String url = System.getenv("FLOW_DATA_MQTT_URL");
        if (url == null || url.isBlank()) return;
        if (!models.configured()) throw new IllegalStateException("Configure FLOW_DATA_JDBC_URL for MQTT");
        URI uri = URI.create(url);
        if (uri.getHost() == null || uri.getUserInfo() != null ||
                !("ssl".equals(uri.getScheme()) || ("tcp".equals(uri.getScheme()) && "127.0.0.1".equals(uri.getHost()))))
            throw new IllegalArgumentException("Use ssl:// or local tcp://127.0.0.1");
        MqttConnectOptions options = new MqttConnectOptions();
        options.setUserName(System.getenv().getOrDefault("FLOW_DATA_MQTT_USER", "engine"));
        String secret = Files.readString(Path.of(System.getenv("FLOW_DATA_MQTT_PASSWORD_FILE"))).strip();
        if (secret.isEmpty()) throw new IllegalArgumentException("Missing MQTT password");
        options.setPassword(secret.toCharArray());
        options.setHttpsHostnameVerificationEnabled(true);
        options.setConnectionTimeout(4);
        options.setKeepAliveInterval(20);
        options.setMaxInflight(128);
        if(!clientId.isEmpty() && !clientId.matches("[A-Za-z0-9_-]{1,64}"))throw new IllegalArgumentException("Invalid MQTT client ID");
        options.setCleanSession(clientId.isEmpty());
        client = new MqttClient(url, clientId.isEmpty()?MqttClient.generateClientId():clientId, new MemoryPersistence());
        client.setTimeToWait(6000);
        client.setCallback(new MqttCallback() {
            public void connectionLost(Throwable cause) { ready=false; failures++; }
            public void deliveryComplete(IMqttDeliveryToken token) {}
            public void messageArrived(String topic, MqttMessage msg) {
                try {
                    boolean reply=topic.endsWith("/replies");
                    boolean confirmed=topic.endsWith("/confirmed");
                    String telemetry=topic.replace("/replies","/telemetry").replace("/confirmed","/telemetry");
                    var route = models.route(telemetry);
                    if (route == null || msg.isRetained() || msg.getPayload().length > 262144)
                        throw new IllegalArgumentException();
                    if(reply){ calls.reply(route,msg.getPayload()); return; }
                    var body = mapper.readValue(msg.getPayload(), Payload.class);
                    var batch=new TagEngine.Batch(route.team(),route.id(),body.timestamp(),body.points());
                    if(confirmed){
                        TagEngine.validateBatch(batch);
                        String hash=java.util.HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(msg.getPayload()));
                        if(!receipts.offer(new Receipt(route,body,hash,System.nanoTime()+TimeUnit.SECONDS.toNanos(20),false)))
                            ackFailures.increment();
                    } else queue.submit(batch,() -> route.equals(models.route(telemetry)));
                    paths.observe(route,body);
                } catch (Exception badMessage) {
                    rejected.increment();
                }
            }
        });
        // Never wait for the broker while committing tag values or handling an MQTT callback.
        tags.onChange((key,sample) -> {
            for (var target : models.outputs(key)) {
                try {
                    out.execute(() -> {
                        try {
                            if (!ready || !models.outputs(key).contains(target)) {
                                dropped.increment();
                                return;
                            }
                            var b = target.binding();
                            var r = ModelsApi.evaluate(target.field(),b,sample,target.staleMs());
                            var data = new Property(b.asset(),b.property(),target.field().unit(),r.state(),
                                    r.value(),r.timestamp(),r.timestamp()+target.staleMs());
                            client.publish("flow/v1/"+b.destination()+"/properties",mapper.writeValueAsBytes(data),1,false);
                            published.increment();
                        } catch (Exception failure) { dropped.increment(); }
                    });
                } catch (RejectedExecutionException full) { dropped.increment(); }
            }
        });
        tags.onBatch(keys -> {
            uns.publish(keys,models,tags,mapper,client);
            var affected = new java.util.HashSet<Formula.Plan>();
            for (var key : keys) affected.addAll(models.calculations(key));
            for (var plan : affected) {
                var samples = plan.snapshot(tags);
                if (samples.contains(null)) continue;
                try {
                    out.execute(() -> {
                        try {
                            if (!ready || !models.calculations(plan.operands().getFirst().key()).contains(plan)) {
                                dropped.increment();
                                return;
                            }
                            Formula f = plan.formula();
                            var v = plan.calculate(samples);
                            var data = new Calculated(f.asset(),f.property(),f.unit(),v.state(),v.value(),
                                    v.timestamp(),v.expires(),v.times());
                            client.publish("flow/v1/"+f.destination()+"/properties",mapper.writeValueAsBytes(data),1,false);
                            published.increment();
                        } catch (Exception failure) { dropped.increment(); }
                    });
                } catch (RejectedExecutionException full) { dropped.increment(); }
            }
        });
        confirmations.scheduleWithFixedDelay(()->confirm(mapper,queue),200,200,TimeUnit.MILLISECONDS);
        retry.scheduleWithFixedDelay(() -> {
            try {
                if(System.currentTimeMillis()<retryAt)return;
                if (!client.isConnected()) {
                    ready = false;
                    client.connect(options);
                }
                if (!ready) {
                    client.subscribe("flow/v1/+/telemetry", 1);
                    client.subscribe("flow/v1/+/replies",1);
                    client.subscribe("flow/v1/+/confirmed",1);
                    connections++;
                    consecutive=0;
                    retryAt=0;
                    ready = true;
                }
            } catch (MqttException e) {
                ready=false;
                failures++;
                retryAt=System.currentTimeMillis()+Math.min(30000L,1000L<<Math.min(consecutive++,5))
                    +ThreadLocalRandom.current().nextInt(500);
            }
        }, 0, 1, TimeUnit.SECONDS);
    }

    void dispatch(String team,Catalog.Service service,RemoteCalls.Request request,byte[] payload){
        String source=service.source();
        Runnable unavailable=()->{
            try { calls.finish(team,source,request.id(),"UNAVAILABLE",null); }
            catch(Exception e){ dropped.increment(); }
        };
        try {
            out.execute(()->{
                var model=models.get(team);
                if(!ready || System.currentTimeMillis()>=request.expires() ||
                    !model.catalog().services().contains(service) || model.sources().stream().noneMatch(s->s.enabled() && s.id().equals(source))){
                    unavailable.run();
                    return;
                }
                try { client.publish("flow/v1/"+source+"/requests",payload,1,false); }
                catch(MqttException uncertain){ dropped.increment(); } // A lost PUBACK does not prove non-execution.
            });
        } catch(RejectedExecutionException full){ unavailable.run(); }
    }

    Status status() {
        return new Status(client == null ? "disabled" : ready && client.isConnected() ? "online" : "offline", rejected.sum(), published.sum(), dropped.sum(),!clientId.isEmpty(),connections,failures,retryAt,receipts.size(),storedAcks.sum(),ackFailures.sum(),uns.status());
    }

    @PreDestroy void close() throws Exception {
        uns.stop();out.shutdownNow();
        retry.shutdownNow();
        confirmations.shutdownNow();
        if (client == null) return;
        retry.awaitTermination(8, TimeUnit.SECONDS);
        try { if (client.isConnected()) client.disconnect(1000); }
        finally { client.close(true); }
    }
}
