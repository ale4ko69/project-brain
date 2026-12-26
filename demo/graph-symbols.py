"""Extract syntax from approved indexed Python text; never execute source code."""
import ast
import json
import sys

def inspect(source):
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
    return {"symbols":symbols,"imports":imports,"parsed":True}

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
            result=inspect(item["content"])
        except (SyntaxError,ValueError,RecursionError,MemoryError):
            result={"symbols":[],"imports":[],"parsed":False}
        output.append({"path":item["path"],**result})
    print(json.dumps(output,ensure_ascii=True,separators=(",",":")))
if __name__=="__main__":
    main()
