package flow.data;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static flow.data.ModelStore.*;

class NamespaceTest {
    @Test void existingAssetAndCatalogRemainReadable() throws Exception {
        var json=new ObjectMapper();
        var a=json.readValue("{\"name\":\"펌프\",\"template\":\"회전기\"}",Asset.class);
        assertEquals("펌프",a.label());
        assertEquals("",a.folder());
        var catalog=json.readValue("{\"shapes\":[],\"services\":[],\"subscriptions\":[],\"links\":[]}",Catalog.class);
        assertEquals(List.of(),catalog.folders());
        assertNotEquals(Namespace.legacyId("a",a.name()),Namespace.legacyId("b",a.name()));
        assertEquals(Namespace.legacyId("a",a.name()),Namespace.legacyId("a","펌프"));
    }

    @Test void sameLabelsInDifferentLocationsAndChildFirst() {
        var folders=new ArrayList<String>();
        Namespace.folder("공장/1라인",folders);
        Namespace.folder("공장/2라인",folders);
        assertEquals(3,folders.size());
        assertThrows(IllegalArgumentException.class,()->Namespace.folder("공장//설비",folders));
        var c=new Catalog(List.of(new Catalog.Link("child","a","PARENT")),List.of(),List.of(),List.of(),folders);
        var a=new Asset("a","type","1","펌프","공장/1라인");
        var b=new Asset("b","type","2","펌프","공장/2라인");
        var child=new Asset("child","type","3","모터","");
        var model=new Model(1,List.of(),List.of(),List.of(child,a,b),List.of(),List.of(),List.of(),c);
        assertEquals("공장/1라인/펌프/모터",Namespace.paths(model).get("child"));
        assertEquals("공장/2라인/펌프",Namespace.paths(model).get("b"));
    }
}
