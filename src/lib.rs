//! mirador library surface.
//!
//! The binary is a thin wrapper; modules are public so integration tests can
//! exercise the renderer and server without going through the process boundary.

pub mod archive;
pub mod assets;
pub mod cli;
pub mod encoding;
pub mod file_icons;
pub mod fsutil;
mod html_escape;
pub mod instance;
pub mod instances_cli;
pub mod limits;
pub mod offline;
pub mod plugin;
mod plugins;
pub mod render;
pub mod server;
pub mod settings;
pub mod settings_link;
pub mod theme;
pub mod trust;
mod util;
