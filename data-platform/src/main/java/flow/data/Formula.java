package flow.data;

import java.math.BigDecimal;
import static java.math.MathContext.DECIMAL64;
import java.util.*;
import static flow.data.ModelStore.*;
import static flow.data.ModelsApi.require;

/** An arithmetic expression over numeric properties and derived values. */
record Formula(String asset, String property, String unit, String expression,
               List<Input> inputs, String destination) {
    record Input(String asset, String property) {}
    record Operand(TagEngine.Key key, Binding binding, Field field, Source source) {}
    record Value(String state, BigDecimal value, long timestamp, long expires, List<Long> times) {}
    interface Expr { BigDecimal eval(BigDecimal[] args); }

    record Plan(Formula formula, List<Operand> operands, Expr expr) {
        List<TagEngine.Sample> snapshot(TagEngine tags) {
            synchronized (tags) {
                return operands.stream().map(o -> tags.read(o.key())).toList();
            }
        }

        Value calculate(List<TagEngine.Sample> samples) {
            long timestamp = 0, expires = Long.MAX_VALUE;
            String state = "GOOD";
            var values = new BigDecimal[operands.size()];
            var times = new ArrayList<Long>();
            for (int i=0; i<operands.size(); i++) {
                Operand op = operands.get(i);
                TagEngine.Sample point = samples.get(i);
                if (!op.source().enabled()) return new Value("DISABLED",null,0,0,List.of());
                if (point == null) return new Value("WAITING",null,0,0,List.of());
                var reading = ModelsApi.evaluate(op.field(),op.binding(),point,op.source().staleMs());
                times.add(point.timestamp());
                timestamp = Math.max(timestamp,point.timestamp());
                expires = Math.min(expires,point.timestamp()+op.source().staleMs());
                if (QUALITY.indexOf(reading.state()) > QUALITY.indexOf(state)) state = reading.state();
                values[i] = (BigDecimal) reading.value();
            }
            if ("TYPE_ERROR".equals(state)) return new Value(state,null,timestamp,expires,times);
            try {
                var value = expr.eval(values);
                if (!Double.isFinite(value.doubleValue())) throw new ArithmeticException();
                return new Value(state,value,timestamp,expires,times);
            } catch (ArithmeticException error) {
                return new Value("CALC_ERROR",null,timestamp,expires,times);
            }
        }
    }
    private static final List<String> QUALITY = List.of("GOOD","UNCERTAIN","STALE","BAD","TYPE_ERROR");

    Plan compile(String team, Model model) {
        var operands=new ArrayList<Operand>();
        Expr expr=expand(team,model,operands,new HashSet<>());
        return new Plan(this,operands,expr);
    }

    private Expr expand(String team,Model model,List<Operand> operands,Set<Input> path){
        var id=new Input(asset,property);
        require(path.size()<8 && path.add(id));
        TagEngine.validate(property);
        require(unit != null && unit.length() <= 24);
        require(inputs != null && !inputs.isEmpty() && inputs.size() <= 8);
        require(ModelsApi.definition(model,asset).fields().stream().noneMatch(f -> f.name().equals(property)));
        if (destination != null) ModelsApi.source(model,destination);
        var args=new ArrayList<Expr>();
        for (Input input : inputs) {
            require(input != null);
            var nested=model.formulas().stream().filter(f->f.asset().equals(input.asset()) &&
                f.property().equals(input.property())).findFirst();
            if(nested.isPresent()){
                args.add(nested.get().expand(team,model,operands,path));
                continue;
            }
            int index=operands.size();
            require(index<64);
            args.add(values->values[index]);
            Field field = ModelsApi.definition(model,input.asset()).fields().stream()
                    .filter(f -> f.name().equals(input.property()) && f.type()==Kind.NUMBER)
                    .findFirst().orElseThrow(IllegalArgumentException::new);
            Binding b = model.bindings().stream().filter(x -> x.asset().equals(input.asset())
                    && x.property().equals(input.property())).findFirst().orElseThrow(IllegalArgumentException::new);
            operands.add(new Operand(new TagEngine.Key(team,b.source(),b.tag()),b,field,ModelsApi.source(model,b.source())));
        }
        path.remove(id);
        Expr operation=parse(expression,inputs.size());
        return values->{
            var evaluated=new BigDecimal[args.size()];
            for(int i=0;i<args.size();i++) evaluated[i]=args.get(i).eval(values);
            var result=operation.eval(evaluated);
            if(!Double.isFinite(result.doubleValue())) throw new ArithmeticException();
            return result;
        };
    }

    static Expr parse(String text, int size) {
        require(text != null && text.length() <= 256 && size >= 1 && size <= 8);
        var parser = new Parser(text,size);
        Expr result = parser.sum();
        require(parser.peek() == -1 && parser.used.cardinality() == size);
        return result;
    }

    // No scripting runtime, reflection or external calls. Input size bounds recursion.
    private static final class Parser {
        final String text;
        final int size;
        final BitSet used = new BitSet();
        int pos;
        Parser(String text,int size) { this.text=text; this.size=size; }
        int peek() {
            while (pos<text.length() && Character.isWhitespace(text.charAt(pos))) pos++;
            return pos<text.length() ? text.charAt(pos) : -1;
        }
        Expr sum() {
            Expr value = product();
            while (peek()=='+' || peek()=='-') {
                char op = text.charAt(pos++);
                Expr a=value, b=product();
                value = op=='+' ? v -> a.eval(v).add(b.eval(v),DECIMAL64)
                                : v -> a.eval(v).subtract(b.eval(v),DECIMAL64);
            }
            return value;
        }
        Expr product() {
            Expr value=atom();
            while (peek()=='*' || peek()=='/') {
                char op=text.charAt(pos++);
                Expr a=value, b=atom();
                value = op=='*' ? v -> a.eval(v).multiply(b.eval(v),DECIMAL64)
                                : v -> a.eval(v).divide(b.eval(v),DECIMAL64);
            }
            return value;
        }
        Expr atom() {
            int c=peek();
            if (c=='(') {
                pos++;
                Expr nested=sum();
                require(peek()==')');
                pos++;
                return nested;
            }
            if (c=='-' || c=='+') {
                pos++;
                Expr n=atom();
                return c=='-' ? v -> n.eval(v).negate() : n;
            }
            if (c>='A' && c<'A'+size) {
                pos++;
                used.set(c-'A');
                return v -> v[c-'A'];
            }
            int start=pos;
            while (pos<text.length() && "0123456789.".indexOf(text.charAt(pos))>=0) pos++;
            require(pos>start && pos-start<=32);
            var constant = new BigDecimal(text.substring(start,pos));
            return v -> constant;
        }
    }
}
