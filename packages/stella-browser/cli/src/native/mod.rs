#[allow(dead_code)]
pub mod actions;
#[allow(dead_code)]
pub mod auth;
pub mod bridge_auth;
#[allow(dead_code)]
pub mod browser;
#[allow(dead_code)]
pub mod cdp;
#[allow(dead_code)]
pub mod cookies;
#[allow(dead_code)]
pub mod daemon;
#[allow(dead_code)]
pub mod dialogs;
pub mod downloads;
pub mod diff;
#[allow(dead_code)]
pub mod element;
#[allow(dead_code)]
pub mod extension_bridge;
pub mod extension_clients;
pub(crate) mod extension_pipe;
pub mod human;
#[allow(dead_code)]
pub mod inspect_server;
#[allow(dead_code)]
pub mod interaction;
#[allow(dead_code)]
pub mod native_host;
#[allow(dead_code)]
pub mod network;
mod network_log;
pub mod parent_watch;
#[allow(dead_code)]
pub mod policy;
#[allow(dead_code)]
pub mod providers;
#[allow(dead_code)]
pub mod recording;
#[allow(dead_code)]
pub mod screenshot;
#[allow(dead_code)]
pub mod selector;
#[allow(dead_code)]
pub mod snapshot;
#[allow(dead_code)]
pub mod state;
#[allow(dead_code)]
pub mod storage;
#[allow(dead_code)]
pub mod stream;
#[allow(dead_code)]
pub mod tracing;
#[allow(dead_code)]
pub mod webdriver;
pub mod world;

#[cfg(test)]
mod contract_tests;
#[cfg(test)]
mod e2e_tests;
#[cfg(test)]
mod parity_tests;
