mod db;
mod models {
    pub mod task;
}
mod routes;

use axum::{Extension, Router};
use sqlx::SqlitePool;
use std::sync::Arc;
use tower_http::cors::CorsLayer;

pub use db::init_db;

pub fn app(pool: SqlitePool) -> Router {
    Router::new()
        .nest("/api", routes::router())
        .layer(Extension(Arc::new(pool)))
        .layer(CorsLayer::new())
}
