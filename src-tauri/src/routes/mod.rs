pub mod config;
pub mod engine;
pub mod google;
pub mod places;
pub mod platform;
pub mod types;

pub type TauResult<T> = Result<T, String>;
