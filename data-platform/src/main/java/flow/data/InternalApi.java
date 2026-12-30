package flow.data;

import jakarta.servlet.*;
import jakarta.servlet.http.*;
import java.io.IOException;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.Map;
import static java.nio.charset.StandardCharsets.UTF_8;
import org.springframework.context.annotation.Bean;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/internal/v1")
class InternalApi {
    private final TagEngine engine;
    private final IngestQueue queue;
    private final IndustrialMqtt mqtt;
    InternalApi(TagEngine engine, IngestQueue queue, IndustrialMqtt mqtt) {
        this.engine = engine;
        this.queue = queue;
        this.mqtt = mqtt;
    }

    @Bean
    Filter serviceAuth() throws IOException {
        String file = System.getenv("FLOW_DATA_KEY_FILE");
        if (file == null || file.isBlank()) throw new IllegalStateException("Set FLOW_DATA_KEY_FILE");
        String token = Files.readString(Path.of(file)).strip();
        if (!token.matches("[a-f0-9]{64}")) throw new IllegalStateException("Invalid service key");
        byte[] expected = ("Bearer " + token).getBytes(UTF_8);
        return (request, response, chain) -> {
            var req = (HttpServletRequest) request;
            var res = (HttpServletResponse) response;
            res.setHeader("Cache-Control", "no-store");
            String auth = req.getHeader("Authorization");
            if (auth == null || !MessageDigest.isEqual(expected, auth.getBytes(UTF_8))) {
                res.setStatus(401);
                return;
            }
            if (req.getContentLengthLong() > 262144 || req.getHeader("Transfer-Encoding") != null) {
                res.setStatus(413);
                return;
            }
            chain.doFilter(request, response);
        };
    }

    @GetMapping("/status")
    Map<String,Object> status() {
        return Map.of("engine",EngineSupervisor.identity(),"service", "flow-data-platform", "version", 1,
                "java", Runtime.version().feature(), "stats", engine.stats(), "mqtt", mqtt.status(), "queue", queue.stats());
    }

    @PostMapping("/batches")
    TagEngine.Result ingest(@RequestBody TagEngine.Batch batch) { return queue.submit(batch); }

    @GetMapping("/latest")
    ResponseEntity<TagEngine.Sample> latest(@RequestParam String team,
            @RequestParam String source, @RequestParam String tag) {
        return ResponseEntity.ofNullable(engine.read(new TagEngine.Key(team, source, tag)));
    }

    @ExceptionHandler(IllegalArgumentException.class)
    ResponseEntity<Void> invalid() { return ResponseEntity.badRequest().build(); }

    @ExceptionHandler(java.util.concurrent.RejectedExecutionException.class)
    ResponseEntity<Void> busy() { return ResponseEntity.status(429).build(); }

    @ExceptionHandler({TagEngine.CapacityExceeded.class, Historian.StorageFailure.class})
    ResponseEntity<Void> full() { return ResponseEntity.status(507).build(); }
}
