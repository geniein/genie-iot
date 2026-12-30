package flow.data;

import java.util.*;
import static flow.data.ModelStore.*;
import static flow.data.ModelsApi.require;

record AssetBatch(List<Row> rows, List<String> errors) {
    record Row(int line, String name, String template, String parent, int fields) {}

    static AssetBatch parse(Model model, String text) {
        require(text != null && text.length() <= 210000);
        var names = new HashSet<String>();
        model.assets().forEach(a -> names.add(a.name()));
        var templates = new HashMap<String,Integer>();
        model.templates().forEach(t -> templates.put(t.name(), t.fields().size()));
        var rows = new ArrayList<Row>();
        var errors = new ArrayList<String>();
        var parents = new HashMap<String,String>();
        int line = 0, count = 0;
        for (String raw : text.split("\\R")) {
            line++;
            if (raw.isBlank()) continue;
            require(++count <= 500);
            String[] cells = raw.split("[,\\t]", -1);
            String label = line + "행 · ";
            if (cells.length < 2 || cells.length > 3) {
                errors.add(label + "두 칸 또는 세 칸을 입력하세요.");
                continue;
            }
            String name = cells[0].strip(), template = cells[1].strip();
            String parent = cells.length == 3 ? cells[2].strip() : "";
            try { TagEngine.validate(name); }
            catch (IllegalArgumentException e) {
                errors.add(label + "설비 이름을 확인하세요.");
                continue;
            }
            if (!names.add(name)) {
                errors.add(label + "중복 설비 · " + name);
                continue;
            }
            if (!templates.containsKey(template)) errors.add(label + "없는 템플릿 · " + template);
            if (!parent.isEmpty()) parents.put(name, parent);
            rows.add(new Row(line, name, template, parent, templates.getOrDefault(template, 0)));
        }
        if (count == 0) errors.add("등록할 설비를 입력하세요.");
        // Existing assets cannot point to a newly created parent.
        for (Row row : rows) {
            if (row.parent().isEmpty()) continue;
            if (!names.contains(row.parent())) errors.add(row.line() + "행 · 없는 상위 설비 · " + row.parent());
            String p = row.parent();
            for (int i = 0; p != null && i < rows.size(); i++) {
                if (p.equals(row.name())) {
                    errors.add(row.line() + "행 · 상위 설비 순환 · " + p);
                    break;
                }
                p = parents.get(p);
            }
        }
        return new AssetBatch(rows, errors);
    }
}
