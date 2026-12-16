"""Measure production Rust via the real integration test, without test-only code in scope."""
import http.client
import json
from pathlib import Path
import socket
import sys
import subprocess
import tempfile
import time
import os

toolchain = "+nightly-2026-11-26"
root = Path.cwd().resolve()
sources = set((root / "src").rglob("*.rs"))
if not sources or not (root / "Cargo.toml").is_file():
    raise SystemExit("Run this helper from server/")

def capture(*args, **kwargs):
    return subprocess.check_output(args, text=True, **kwargs)

with tempfile.TemporaryDirectory(prefix="gpt-oss-rust-coverage-") as scratch:
    work = Path(scratch)
    env = dict(os.environ, CARGO_TARGET_DIR=str(work / "target"),
               RUSTFLAGS="-C instrument-coverage -Z coverage-options=branch -C llvm-args=-runtime-counter-relocation",
               LLVM_PROFILE_FILE=str(work / "build-%p-%m.profraw"))
    build = capture("cargo", toolchain, "test", "--test", "api_runtime_coverage",
                    "--locked", "--no-run", "--message-format=json", env=env)
    artifacts = [json.loads(line) for line in build.splitlines()]
    tests = [r for r in artifacts if r.get("reason") == "compiler-artifact"
             and r.get("executable") and r["target"]["name"] == "api_runtime_coverage"]
    if len(tests) != 1:
        raise SystemExit("Expected one exact integration test binary")
    exe = tests[0]["executable"]
    env["LLVM_PROFILE_FILE"] = str(work / "coverage-%p-%m.profraw")
    subprocess.run([exe], check=True, env=env)
    objects = sorted({r["executable"] for r in artifacts if r.get("executable")
                      and r.get("reason") == "compiler-artifact"
                      and Path(r["target"]["src_path"]).resolve() == root / "src/main.rs"
                      and not r["profile"]["test"]})
    if len(objects) != 1:
        raise SystemExit("Expected one production executable")
    # The production binary exits normally after reporting the expected bind error,
    # allowing the instrumented runtime to flush startup counters.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as occupied:
        occupied.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        occupied.bind(("127.0.0.1", 3000))
        occupied.listen()
        failure = subprocess.run(objects, cwd=work, env=env, text=True, capture_output=True, timeout=15)
        if failure.returncode == 0 or "AddrInUse" not in failure.stderr or not (work / "tasks.db").is_file():
            raise SystemExit("Unexpected startup result: " + failure.stderr)
        print("Verified production startup reports an occupied port after opening SQLite")
    # Linux continuous counters record successful serve() without changing the
    # program just to add a test shutdown hook.
    live = dict(env, LLVM_PROFILE_FILE=str(work / "coverage-%p-%m%c.profraw"))
    log_path = work / "server.log"
    with log_path.open("w") as log, subprocess.Popen(
        objects, cwd=work, env=live, stdout=log, stderr=subprocess.STDOUT,
    ) as process:
        try:
            deadline = time.monotonic() + 10
            while "Server listening on 127.0.0.1:3000" not in log_path.read_text():
                if process.poll() is not None or time.monotonic() >= deadline:
                    raise RuntimeError("Could not start instrumented server: " + log_path.read_text())
                time.sleep(0.025)
            connection = http.client.HTTPConnection("127.0.0.1", 3000, timeout=5)
            try:
                connection.request("GET", "/api/tasks")
                response = connection.getresponse()
                if response.status != 200 or json.loads(response.read()) != []:
                    raise RuntimeError("Real server did not return its fresh SQLite task list")
            finally:
                connection.close()
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
    print("Executable smoke passed: real main and fresh SQLite over loopback HTTP")
    profiles = sorted(str(p) for p in work.glob("coverage-*.profraw"))
    if not profiles:
        raise SystemExit("No profiles were generated")
    host = next(line.split(": ", 1)[1] for line in capture("rustc", toolchain, "-vV")
                .splitlines() if line.startswith("host: "))
    tools = Path(capture("rustc", toolchain, "--print", "sysroot").strip()) / "lib/rustlib" / host / "bin"
    profile = work / "coverage.profdata"
    subprocess.run([tools/"llvm-profdata", "merge", "-sparse", *profiles, "-o", profile], check=True)
    report = json.loads(capture(tools/"llvm-cov", "export", "-summary-only",
                                f"-instr-profile={profile}", exe,
                                *(f"-object={p}" for p in objects)))
    rows = {}
    for data in report["data"]:
        for entry in data["files"]:
            path = Path(entry["filename"]).resolve()
            if path in sources:
                if path in rows:
                    raise SystemExit(f"Duplicate coverage summary for {path.relative_to(root)}")
                rows[path] = entry["summary"]
    counts = {k: [0, 0] for k in ["lines", "branches"]}
    for path in sorted(sources):
        row = rows.get(path)
        if row is None:
            print(path.relative_to(root), "unmapped: not omitted from authored scope")
            continue
        for category in counts:
            counts[category][0] += row[category]["covered"]
            counts[category][1] += row[category]["count"]
        print(path.relative_to(root), {k: (row[k]["covered"], row[k]["count"]) for k in counts})
    print("MEASURED TOTAL:", counts)
    declaration = root / "src/models/task.rs"
    # Exact declaration-only derive model; future authored executable content in
    # this file must be measured before it can remain outside the counters.
    assert declaration.read_text() == "use serde::{Deserialize, Serialize};\n\n#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]\npub struct Task {\n    pub id: i64,\n    pub title: String,\n    pub description: Option<String>,\n    pub completed: bool,\n    pub created_at: String,\n    pub updated_at: String,\n}\n"
    missing = sources - rows.keys()
    if missing - {declaration} or counts["branches"][1] == 0:
        raise SystemExit("Incomplete Rust executable inventory")
    if declaration in missing:
        print(declaration.relative_to(root), "data declaration/derive only; no authored executable counters")
    Path(sys.argv[1]).write_text(json.dumps(counts))
