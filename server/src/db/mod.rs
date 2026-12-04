use sqlx::sqlite::SqliteConnectOptions;
use sqlx::SqlitePool;
use tracing::info;

pub async fn init_db() -> Result<SqlitePool, Box<dyn std::error::Error>> {
    let options = SqliteConnectOptions::new().filename("tasks.db").create_if_missing(true);
    let pool = SqlitePool::connect_with(options).await?;
    migrate(&pool).await?;
    info!("Database initialized");
    Ok(pool)
}

async fn migrate(pool: &SqlitePool) -> Result<(), sqlx::migrate::MigrateError> {
    sqlx::migrate!("./server/migrations").run(pool).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    #[tokio::test]
    async fn existing_migration_supports_task_inserts() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        migrate(&pool).await.unwrap();
        migrate(&pool).await.unwrap();
        let (title, completed): (String, bool) =
            sqlx::query_as("INSERT INTO tasks (title) VALUES (?1) RETURNING title, completed")
                .bind("Check migration")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(title, "Check migration");
        assert!(!completed);
    }

    #[tokio::test]
    async fn repaired_server_serves_existing_task_routes() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::{TcpListener, TcpStream};
        use tokio::time::{timeout, Duration};

        async fn request(addr: std::net::SocketAddr, method: &str, body: &str) -> String {
            timeout(Duration::from_secs(5), async {
                let mut stream = TcpStream::connect(addr).await.unwrap();
                let wire = format!(
                    "{method} /api/tasks HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(wire.as_bytes()).await.unwrap();
                let mut output = Vec::new();
                stream.take(8192).read_to_end(&mut output).await.unwrap();
                String::from_utf8(output).unwrap()
            })
            .await
            .expect("local server response timed out")
        }

        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        migrate(&pool).await.unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, crate::app(pool)).await });
        let created = request(addr, "POST", r#"{"title":"A local task"}"#).await;
        let listed = request(addr, "GET", "").await;
        server.abort();
        assert!(created.starts_with("HTTP/1.1 201"), "{created}");
        assert!(listed.starts_with("HTTP/1.1 200"), "{listed}");
        assert!(listed.contains("\"title\":\"A local task\""), "{listed}");
    }
}
