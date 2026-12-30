package flow.data;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.LongAdder;
import org.eclipse.paho.client.mqttv3.MqttClient;
import org.eclipse.paho.client.mqttv3.MqttException;

/** Native UNS traffic has its own bounded queue so a slow subscriber cannot block ingestion. */
final class UnsPublisher {
    private final boolean enabled=Boolean.parseBoolean(System.getenv("FLOW_DATA_UNS"));
    private final ThreadPoolExecutor queue=new ThreadPoolExecutor(1,1,0,TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(2048),Thread.ofPlatform().name("uns-out").factory());
    private final LongAdder sent=new LongAdder(),lost=new LongAdder();
    record Status(boolean enabled,long published,long dropped,int pending){}
    record Message(String asset,String property,String unit,String state,Object value,
                   long timestamp,long expires,List<Long> times,String uid,String path){}
    Status status(){return new Status(enabled,sent.sum(),lost.sum(),queue.getQueue().size());}
    void stop(){queue.shutdownNow();}

    void publish(Set<TagEngine.Key> keys,ModelStore models,TagEngine tags,ObjectMapper mapper,MqttClient client){
        if(!enabled)return;
        var index=models.signals;
        var affected=new LinkedHashSet<Signals.Signal>();
        for(var key:keys)affected.addAll(index.changes.getOrDefault(key,List.of()));
        for(var s:affected){
            var id=s.id();
            var address=index.addresses.get(id);
            if(address==null)continue;
            // Capture the exact input version before the next batch updates the cache.
            var inputs=s.plan()==null?List.of(tags.read(new TagEngine.Key(id.team(),s.source().id(),s.binding().tag())))
                    :s.plan().snapshot(tags);
            if(inputs.stream().anyMatch(Objects::isNull))continue;
            try{
                queue.execute(()->{
                    try{
                        if(!client.isConnected() || models.signals.revisions.get(id.team())!=index.revisions.get(id.team())){
                            lost.increment();return;
                        }
                        Message message;
                        if(s.plan()==null){
                            var r=ModelsApi.evaluate(s.field(),s.binding(),inputs.getFirst(),s.source().staleMs());
                            message=new Message(id.asset(),id.property(),s.unit(),r.state(),r.value(),r.timestamp(),
                                r.timestamp()+s.source().staleMs(),List.of(r.timestamp()),address.uid(),address.path());
                        }else{
                            var r=s.plan().calculate(inputs);
                            message=new Message(id.asset(),id.property(),s.unit(),r.state(),r.value(),r.timestamp(),
                                r.expires(),r.times(),address.uid(),address.path());
                        }
                        byte[] payload=mapper.writeValueAsBytes(message);
                        // Paho rejects a full in-flight window before sending. Retry only that case.
                        for(int delay=2;;delay*=2){
                            try {
                                client.publish(address.topic(),payload,1,false);
                                break;
                            } catch(MqttException e){
                                if(e.getReasonCode()!=MqttException.REASON_CODE_MAX_INFLIGHT || delay>128)throw e;
                                Thread.sleep(delay);
                                if(models.signals.revisions.get(id.team())!=index.revisions.get(id.team())){
                                    lost.increment();return;
                                }
                            }
                        }
                        sent.increment();
                    }catch(Exception e){lost.increment();}
                });
            }catch(RejectedExecutionException e){lost.increment();}
        }
    }
}
