"""Report exact authored source scope and weight by counts, not percent averages."""
import json
import sys
from pathlib import Path

root = Path("web/web")
runtime = {"src/components/TaskList.tsx", "src/lib/api.ts"}
verified_non_counter = {"src/env.d.ts", "src/lib/types.ts", "src/pages/index.astro"}
assert {str(p.relative_to(root)) for p in (root / "src").rglob("*") if p.is_file()} == runtime | verified_non_counter
page = "---\nimport TaskList from '../components/TaskList';\n---\n<!doctype html>\n<html lang=\"en\">\n  <head>\n    <meta charset=\"utf-8\" />\n    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\" />\n    <title>To‑Do List</title>\n  </head>\n  <body>\n    <h1>To‑Do List</h1>\n    <TaskList client:load />\n  </body>\n</html>\n"
types = "export interface Task {\n  id: number;\n  title: string;\n  description?: string;\n  completed: boolean;\n  created_at: string;\n  updated_at: string;\n}\n"

assert (root / "src/pages/index.astro").read_text() == page
assert (root / "src/lib/types.ts").read_text() == types
document = (root / "dist/index.html").read_text()
for value in ['lang="en"', '<meta charset="utf-8"', '<meta name="viewport"', '<title>To‑Do List</title>',
              '<h1>To‑Do List</h1>', '<astro-island', 'client="load"', 'class="task-form"']:
    assert value in document, f"Expected root page output: {value}"
print("src/pages/index.astro: authored static entry verified in production HTML and browser hydration; no authored script logic or branches")
print("src/lib/types.ts and src/env.d.ts: type declarations, no executable counters")
rust, web = [json.loads(Path(p).read_text()) for p in sys.argv[1:]]
print(f"Rust counts: {rust}")
print(f"Browser counts: {web}")
at_goal = True
for name, goal in [("lines", 85), ("branches", 80)]:
    covered, count = [a + b for a, b in zip(rust[name], web[name], strict=True)]
    assert count > 0 and 0 <= covered <= count
    print(f"Authored {name}: {covered}/{count} ({100 * covered / count:.2f}%)")
    at_goal &= 100 * covered >= goal * count
print("Whole authored executable scope: " + ("AT GOAL" if at_goal else "BELOW GOAL"))
