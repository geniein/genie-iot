package flow.data;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;

@SpringBootApplication
public class DataPlatform {
    public static void main(String[] args) throws Exception {
        if(EngineSupervisor.managed()){
            if(System.getenv(EngineSupervisor.SLOT)==null){
                new EngineSupervisor().run();
                return;
            }
            EngineSupervisor.acquire();
        }
        SpringApplication.run(DataPlatform.class, args);
    }
}
