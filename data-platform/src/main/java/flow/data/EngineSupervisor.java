package flow.data;

import java.nio.channels.*;
import java.nio.file.*;
import java.net.*;
import java.net.http.*;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import com.fasterxml.jackson.databind.ObjectMapper;

/** Local cold standby. Only the lock owner may start Spring, MQTT or the history writer. */
final class EngineSupervisor {
    static final String SLOT="FLOW_DATA_WORKER_SLOT";
    static final String PARENT="FLOW_DATA_PARENT_PID";
    private static FileLock leader;
    static boolean managed(){return "true".equals(System.getenv("FLOW_DATA_HA"));}
    static Map<String,Object> identity(){
        return Map.of("pid",ProcessHandle.current().pid(),"slot",System.getenv().getOrDefault(SLOT,"single"));
    }

    static void acquire() throws Exception {
        long parent=Long.parseLong(System.getenv(PARENT));
        var handle=ProcessHandle.current().parent().filter(p->p.pid()==parent).orElseThrow();
        handle.onExit().thenRun(()->System.exit(1));
        String spool=System.getenv("FLOW_DATA_SPOOL");
        var dir=spool==null||spool.isBlank()?Path.of(System.getenv().getOrDefault("STATE",".state"),"industrial-spool"):Path.of(spool);
        Files.createDirectories(dir);
        var channel=FileChannel.open(dir.resolve(".leader"),StandardOpenOption.CREATE,StandardOpenOption.WRITE);
        leader=channel.lock();
        System.out.println("Active engine "+identity());
    }

    private final List<Process> workers=new CopyOnWriteArrayList<>();
    private volatile boolean stopping;
    private final HttpClient http=HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build();
    private final ObjectMapper json=new ObjectMapper();

    private void slot(String slot){
        int delay=1;
        while(!stopping){
            long start=System.nanoTime();
            try{
                var builder=new ProcessBuilder(Path.of(System.getProperty("java.home"),"bin","java").toString(),
                    "-jar",System.getProperty("java.class.path")).inheritIO();
                builder.environment().put(SLOT,slot);
                builder.environment().put(PARENT,Long.toString(ProcessHandle.current().pid()));
                var child=builder.start();
                workers.add(child);
                if(stopping)child.destroy();
                int code=child.waitFor();
                workers.remove(child);
                if(!stopping)System.err.println("Engine "+slot+" exited "+code+", replacing worker");
            }catch(Exception e){System.err.println("Engine launch failed: "+e.getClass().getSimpleName());}
            if(System.nanoTime()-start>60_000_000_000L)delay=1;
            try{Thread.sleep(delay*1000L);}catch(InterruptedException e){return;}
            delay=Math.min(30,delay*2);
        }
    }

    void run() throws Exception {
        var key=Files.readString(Path.of(System.getenv("FLOW_DATA_KEY_FILE"))).strip();
        var uri=URI.create("http://127.0.0.1:"+System.getenv().getOrDefault("FLOW_DATA_PORT","3500")+"/internal/v1/status");
        var request=HttpRequest.newBuilder(uri).timeout(Duration.ofSeconds(3)).header("Authorization","Bearer "+key).build();
        Runtime.getRuntime().addShutdownHook(new Thread(()->{
            stopping=true;
            workers.forEach(Process::destroy);
            for(var p:workers)try{if(!p.waitFor(12,TimeUnit.SECONDS))p.destroyForcibly();}
            catch(InterruptedException e){p.destroyForcibly();}
        }));
        for(String name:List.of("A","B"))Thread.ofPlatform().daemon().start(()->slot(name));
        Process active=null;
        int misses=0;
        while(!stopping){
            Thread.sleep(2000);
            try{
                var response=http.send(request,HttpResponse.BodyHandlers.ofByteArray());
                if(response.statusCode()!=200)throw new IllegalStateException();
                long pid=json.readTree(response.body()).path("engine").path("pid").asLong();
                active=workers.stream().filter(p->p.pid()==pid).findFirst().orElseThrow();
                misses=0;
            }catch(Exception e){
                if(active!=null && active.isAlive() && ++misses>=5){
                    System.err.println("Engine "+active.pid()+" unresponsive after five probes");
                    active.destroyForcibly();
                    active=null;
                }
            }
        }
    }
}
