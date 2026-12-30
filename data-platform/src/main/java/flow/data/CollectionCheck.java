package flow.data;

import java.util.*;
import static flow.data.ModelStore.*;

final class CollectionCheck {
    record Issue(String asset,String property,String source,String tag,String state,long timestamp) {}
    record Report(String team,long revision,long checkedAt,int assets,int total,int good,
                  List<String> blockers,List<String> warnings,Map<String,Integer> counts,List<Issue> issues) {}

    private final Map<String,Integer> counts = new TreeMap<>();
    private final List<Issue> issues = new ArrayList<>();
    private int total;

    private void inspect(Signals.Id id, Signals index, TagEngine tags) {
        var signal = index.signals.get(id);
        var value = signal == null ? new Signals.Value(null,"UNBOUND",0) : signal.read(tags);
        total++;
        counts.merge(value.quality(),1,Integer::sum);
        if ("GOOD".equals(value.quality()) || issues.size() >= 500) return;
        var binding = signal == null ? null : signal.binding();
        issues.add(new Issue(id.asset(), id.property(), binding == null ? null : signal.source().name(),
                binding == null ? null : binding.tag(), value.quality(), value.time()));
    }

    Report run(String team, Model model, Signals index, TagEngine tags, IndustrialMqtt.Status mqtt,
               IngestQueue.Stats queue, Historian.Metrics history) {
        if (index.revisions.get(team) != model && model.revision() != 0) throw new Conflict();
        var blockers = new ArrayList<String>();
        var warnings = new ArrayList<String>();
        if (!"online".equals(mqtt.state())) blockers.add("MQTT_OFFLINE");
        if (history.blocked()) blockers.add("STORAGE_BLOCKED");
        if (history.writingFailed()) blockers.add("WRITE_FAILED");
        if (queue.pending() >= queue.capacity()) blockers.add("QUEUE_FULL");
        if (history.backlog() > 0) warnings.add("BACKLOG");
        if (mqtt.awaitingStorage() > 0) warnings.add("ACK_PENDING");
        if (model.assets().isEmpty()) blockers.add("NO_ASSETS");
        if (model.bindings().isEmpty()) blockers.add("NO_BINDINGS");
        var templates = new HashMap<String,Template>();
        model.templates().forEach(t -> templates.put(t.name(),t));
        for (var asset : model.assets()) {
            for (var field : templates.get(asset.template()).fields())
                inspect(new Signals.Id(team,asset.name(),field.name()),index,tags);
        }
        for (var formula : model.formulas())
            inspect(new Signals.Id(team,formula.asset(),formula.property()),index,tags);
        return new Report(team,model.revision(),System.currentTimeMillis(),model.assets().size(),total,
                counts.getOrDefault("GOOD",0),blockers,warnings,counts,issues);
    }
}
