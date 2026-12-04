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
}
