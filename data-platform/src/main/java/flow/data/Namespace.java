package flow.data;

import java.util.*;
import java.nio.charset.StandardCharsets;
import static flow.data.ModelStore.*;
import static flow.data.ModelsApi.require;

// Names used by historical series remain immutable. Only labels participate in paths.
final class Namespace {
    static String legacyId(String team,String name) {
        return UUID.nameUUIDFromBytes((team+"\0"+name).getBytes(StandardCharsets.UTF_8)).toString();
    }
    static String join(String prefix,String label) {
        return prefix.isEmpty()?label:prefix+"/"+label;
    }
    static void folder(String path,List<String> folders) {
        require(path!=null && !path.isEmpty() && path.length()<=1024);
        String parent="";
        for(String part:path.split("/",-1)){
            TagEngine.validate(part);
            parent=join(parent,part);
            if(!folders.contains(parent)) folders.add(parent);
        }
    }
    static Map<String,String> paths(Model model) {
        Map<String,Asset> assets=new HashMap<>();
        Map<String,String> parent=new HashMap<>(), result=new LinkedHashMap<>();
        Set<String> ids=new HashSet<>(), used=new HashSet<>(model.catalog().folders());
        for(var l:model.catalog().links()) if("PARENT".equals(l.relation())) parent.put(l.child(),l.target());
        for(var a:model.assets()){
            require(assets.put(a.name(),a)==null && ids.add(a.uid()));
            TagEngine.validate(a.label());
            require(a.folder().isEmpty() || (used.contains(a.folder()) && !parent.containsKey(a.name())));
        }
        for(var a:model.assets()){
            var chain=new ArrayDeque<Asset>();
            String current=a.name();
            while(current!=null && !result.containsKey(current)){
                require(assets.containsKey(current) && chain.size()<assets.size());
                chain.push(assets.get(current));
                current=parent.get(current);
            }
            while(!chain.isEmpty()){
                var x=chain.pop();
                var path=join(result.getOrDefault(parent.get(x.name()),x.folder()),x.label());
                require(used.add(path));
                result.put(x.name(),path);
            }
        }
        return result;
    }
    static void place(ModelsApi.Request r,List<Asset> assets,List<Catalog.Link> links,List<String> folders) {
        TagEngine.validate(r.name());
        String folder=Objects.toString(r.folder(),"");
        require(folder.isEmpty() || r.parent()==null);
        if(!folder.isEmpty()) folder(folder,folders);
        String key;
        if("unsCreate".equals(r.action())){
            String id=UUID.randomUUID().toString();
            key=id;
            assets.add(new Asset(key,r.template(),id,r.name(),folder));
        }else{
            var old=assets.stream().filter(a->a.name().equals(r.asset())).findFirst()
                    .orElseThrow(IllegalArgumentException::new);
            key=old.name();
            assets.set(assets.indexOf(old),new Asset(key,old.template(),old.uid(),r.name(),folder));
            links.removeIf(l->"PARENT".equals(l.relation()) && l.child().equals(key));
        }
        if(r.parent()!=null) links.add(new Catalog.Link(key,r.parent(),"PARENT"));
    }
}
