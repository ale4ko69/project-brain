"""Extract syntax from approved indexed Python text; never execute source code."""
import ast
import json
import sys
import symtable
from collections import Counter

def inspect(source, relations=False):
    tree = ast.parse(source)
    symbols, imports = [], []
    class Visitor(ast.NodeVisitor):
        def __init__(self):
            self.names = []
        def decl(self, node, kind):
            name = node.name
            symbols.append({"name": ".".join(self.names + [name]), "kind": kind,
                            "line": node.lineno, "end": getattr(node, "end_lineno", node.lineno)})
            self.names.append(name)
            self.generic_visit(node)
            self.names.pop()
        def visit_FunctionDef(self, node):
            self.decl(node, "function")
        def visit_AsyncFunctionDef(self, node):
            self.decl(node, "async-function")
        def visit_ClassDef(self, node):
            self.decl(node, "class")
        def visit_Import(self, node):
            for alias in node.names:
                imports.append({"module": alias.name, "level": 0, "line": node.lineno})
        def visit_ImportFrom(self, node):
            if node.module:
                imports.append({"module": node.module, "level": node.level, "line": node.lineno})
            else:
                for alias in node.names:
                    imports.append({"module": alias.name, "level": node.level, "line": node.lineno})
    Visitor().visit(tree)
    if len(symbols)>300 or len(imports)>300:
        raise ValueError("per-file syntax result exceeds bound")
    result={"symbols":symbols,"imports":imports,"parsed":True}
    if relations:
        result.update(static_relations(tree,source))
    return result

def static_relations(tree,source):
    """Conservative lexical syntax only; no execution or dynamic dispatch."""
    bindings=Counter()
    wildcard=False
    class Bindings(ast.NodeVisitor):
        def visit_Name(self,node):
            if isinstance(node.ctx,(ast.Store,ast.Del)):
                bindings[node.id]+=1
        def visit_FunctionDef(self,node):
            bindings[node.name]+=1
            for expr in [*node.decorator_list,*node.args.defaults,*[v for v in node.args.kw_defaults if v]]:
                self.visit(expr)
        visit_AsyncFunctionDef=visit_FunctionDef
        def visit_ClassDef(self,node):
            bindings[node.name]+=1
            for expr in [*node.decorator_list,*node.bases,*[k.value for k in node.keywords]]:
                self.visit(expr)
        def visit_Import(self,node):
            for a in node.names:
                bindings[a.asname or a.name.split(".")[0]]+=1
        def visit_ImportFrom(self,node):
            nonlocal wildcard
            for a in node.names:
                if a.name=="*":
                    wildcard=True
                else:
                    bindings[a.asname or a.name]+=1
        def visit_ExceptHandler(self,node):
            if node.name:
                bindings[node.name]+=1
            self.generic_visit(node)
        def visit_MatchAs(self,node):
            if node.name:
                bindings[node.name]+=1
            self.generic_visit(node)
        def visit_MatchStar(self,node):
            if node.name:
                bindings[node.name]+=1
        def visit_MatchMapping(self,node):
            if node.rest:
                bindings[node.rest]+=1
            self.generic_visit(node)
        # Lambda/comprehension bindings may be ambiguous. Conservative skip.
        def visit_Lambda(self,node):
            self.generic_visit(node)
    Bindings().visit(tree)
    for node in ast.walk(tree):
        if isinstance(node,ast.Global):
            for name in node.names:
                bindings[name]+=1
    def bounded_name(name):
        return len(name.encode("utf-16-le"))<=360
    targets={}
    if not wildcard:
        for n in tree.body:
            if isinstance(n,(ast.FunctionDef,ast.AsyncFunctionDef,ast.ClassDef)) and bindings[n.name]==1 and not n.decorator_list and bounded_name(n.name):
                kind="class" if isinstance(n,ast.ClassDef) else "async-function" if isinstance(n,ast.AsyncFunctionDef) else "function"
                targets[n.name]={"name":n.name,"kind":kind,"line":n.lineno}
            elif isinstance(n,ast.ImportFrom) and n.level>0 and n.module:
                for a in n.names:
                    alias=a.asname or a.name
                    if bindings[alias]==1 and bounded_name(alias) and bounded_name(a.name) and bounded_name(n.module):
                        targets[alias]={"name":a.name,"module":n.module,"level":n.level,"line":n.lineno}
    exports=[v for v in targets.values() if "kind" in v]
    table=symtable.symtable(source,"<approved>","exec")
    candidates=[]
    coverage={"calls":0,"inheritance":0,"dynamic":0,"unresolved":0}
    def lookup_global(tab,name):
        try:
            return tab is not None and tab.lookup(name).is_global()
        except KeyError:
            return False
    def child(tab,node):
        if tab is None:
            return None
        found=[t for t in tab.get_children() if t.get_name()==node.name and t.get_lineno()==node.lineno]
        return found[0] if len(found)==1 else None
    class Relations(ast.NodeVisitor):
        def __init__(self):
            self.tab=table
            self.names=[]
            self.caller=None
        def record(self,node,kind,source_symbol,source_line,expression,tab):
            coverage["calls" if kind=="python-static-call" else "inheritance"]+=1
            if not isinstance(expression,ast.Name):
                coverage["dynamic"]+=1
                return
            target=targets.get(expression.id) if lookup_global(tab,expression.id) else None
            if not source_symbol or not bounded_name(source_symbol) or not target or len(candidates)>=600:
                coverage["unresolved"]+=1
                return
            if kind=="python-static-inheritance" and (target["line"]>=node.lineno or target.get("kind") not in (None,"class")):
                coverage["unresolved"]+=1
                return
            candidates.append({"kind":kind,"sourceSymbol":source_symbol,"sourceLine":source_line,"line":expression.lineno if kind=="python-static-inheritance" else node.lineno,"column":expression.col_offset if kind=="python-static-inheritance" else node.col_offset,"target":target})
        def visit_Call(self,node):
            self.record(node,"python-static-call",*(self.caller or ("",0)),node.func,self.tab)
            self.generic_visit(node)
        def visit_FunctionDef(self,node):
            old_tab,old_caller=self.tab,self.caller
            self.tab=child(self.tab,node)
            self.names.append(node.name)
            self.caller=(".".join(self.names),node.lineno)
            for statement in node.body:
                self.visit(statement)
            self.names.pop()
            self.tab,self.caller=old_tab,old_caller
        visit_AsyncFunctionDef=visit_FunctionDef
        def visit_ClassDef(self,node):
            old_tab,old_caller=self.tab,self.caller
            self.names.append(node.name)
            # Class bases are evaluated in the outer scope. Restrict to a
            # direct top-level definition; nested classes may be dynamic.
            symbol=".".join(self.names) if len(self.names)==1 and node in tree.body else ""
            for base in node.bases:
                self.record(node,"python-static-inheritance",symbol,node.lineno,base,old_tab)
            self.tab,self.caller=child(self.tab,node),None
            for statement in node.body:
                self.visit(statement)
            self.names.pop()
            self.tab,self.caller=old_tab,old_caller
        def unknown_scope(self,node):
            old=self.tab
            self.tab=None
            self.generic_visit(node)
            self.tab=old
        visit_Lambda=unknown_scope
        visit_ListComp=unknown_scope
        visit_SetComp=unknown_scope
        visit_DictComp=unknown_scope
        visit_GeneratorExp=unknown_scope
    Relations().visit(tree)
    return {"exports":exports,"relations":candidates,"relationCoverage":coverage}


def main():
    raw=sys.stdin.buffer.read(9*1024*1024+1)
    if len(raw)>9*1024*1024:
        raise ValueError("input exceeds bound")
    files=json.loads(raw)
    if not isinstance(files,list) or len(files)>1000:
        raise ValueError("invalid input")
    output=[]
    for item in files:
        try:
            result=inspect(item["content"],"--relations" in sys.argv)
        except (SyntaxError,ValueError,RecursionError,MemoryError):
            result={"symbols":[],"imports":[],"parsed":False}
            if "--relations" in sys.argv:
                result.update({"exports":[],"relations":[],"relationCoverage":{"calls":0,"inheritance":0,"dynamic":0,"unresolved":0}})
        output.append({"path":item["path"],**result})
    print(json.dumps(output,ensure_ascii=True,separators=(",",":")))
if __name__=="__main__":
    main()
