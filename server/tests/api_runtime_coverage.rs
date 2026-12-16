use sqlx::sqlite::SqlitePoolOptions;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::{timeout, Duration};

async fn request(addr: std::net::SocketAddr, method: &str, path: &str, body: &str) -> String {
    timeout(Duration::from_secs(5), async {
        let mut stream = TcpStream::connect(addr).await.unwrap();
        let wire = format!(
            "{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}", body.len()
        );
        stream.write_all(wire.as_bytes()).await.unwrap();
        let mut output = Vec::new();
        stream.take(8192).read_to_end(&mut output).await.unwrap();
        String::from_utf8(output).unwrap()
    }).await.expect("local server response timed out")
}

#[tokio::test]
async fn production_router_runs_task_lifecycle_against_sqlite() {
    let pool = SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap();
    sqlx::migrate!("./server/migrations").run(&pool).await.unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, server::app(pool)).await });
    let root = request(addr, "GET", "/api", "").await;
    assert!(root.starts_with("HTTP/1.1 200") && root.contains("\"status\":\"ok\""), "{root}");
    let created = request(addr, "POST", "/api/tasks", r#"{"title":"Coverage task","description":"Scratch only"}"#).await;
    assert!(created.starts_with("HTTP/1.1 201"), "{created}");
    let list = request(addr, "GET", "/api/tasks", "").await;
    assert!(list.starts_with("HTTP/1.1 200") && list.contains("\"title\":\"Coverage task\""), "{list}");
    let changed = request(addr, "PUT", "/api/tasks/1", r#"{"completed":true}"#).await;
    assert!(changed.starts_with("HTTP/1.1 200") && changed.contains("\"completed\":true"), "{changed}");
    let deleted = request(addr, "DELETE", "/api/tasks/1", "").await;
    assert!(deleted.starts_with("HTTP/1.1 204"), "{deleted}");
    let missing = request(addr, "DELETE", "/api/tasks/1", "").await;
    assert!(missing.starts_with("HTTP/1.1 404"), "{missing}");
    let stale = request(addr, "PUT", "/api/tasks/1", r#"{"completed":false}"#).await;
    assert!(stale.starts_with("HTTP/1.1 404"), "{stale}");
    let malformed = request(addr, "POST", "/api/tasks", r#"{"description":"No title"}"#).await;
    assert!(malformed.starts_with("HTTP/1.1 422"), "{malformed}");
    let empty = request(addr, "GET", "/api/tasks", "").await;
    assert!(empty.starts_with("HTTP/1.1 200") && empty.contains("[]"), "{empty}");
    server.abort();
}

#[tokio::test]
async fn missing_task_table_returns_server_errors() {
    let pool = SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, server::app(pool)).await });
    for (method, path, body) in [
        ("GET", "/api/tasks", ""),
        ("POST", "/api/tasks", r#"{"title":"Cannot store"}"#),
        ("PUT", "/api/tasks/1", r#"{"completed":true}"#),
        ("DELETE", "/api/tasks/1", ""),
    ] {
        let output = request(address, method, path, body).await;
        assert!(output.starts_with("HTTP/1.1 500"), "{method}: {output}");
    }
    server.abort();
}

#[tokio::test]
async fn incomplete_legacy_row_returns_server_error_after_update() {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::query("CREATE TABLE tasks (id INTEGER PRIMARY KEY, title TEXT, description TEXT, completed BOOLEAN)")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO tasks VALUES (1, 'Legacy task', NULL, 0)")
        .execute(&pool)
        .await
        .unwrap();

    // Mutating a legacy row can succeed, but decoding it requires timestamps.
    // A 200 would imply a usable task resource and a 404 would misidentify it.
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, server::app(pool)).await });
    let output = request(address, "PUT", "/api/tasks/1", r#"{"completed":true}"#).await;
    server.abort();
    assert!(output.starts_with("HTTP/1.1 500"), "{output}");
}
