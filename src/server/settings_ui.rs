//! Settings origin: pages, session/save handlers, templates and the
//! standalone settings-process runner.
//!
//! Moved out of `server.rs` as part of #161 (settings / instance configuration
//! subdomain). Behaviour, routes and copy are unchanged.

use super::asset_routes::with_settings_assets;

use super::document::{DocumentHead, document_head};

use super::settings_help;

use super::settings_runtime::{
    PortField, displayed_port, displayed_port_string, editor_trust_values, preserve_auto_ports,
    runtime_status_html, saved_trust_values,
};

pub use super::*;

use crate::fsutil::{self, LockMode};

use crate::limits::{
    TEXT_ARCHIVE_CACHE_BYTES, TEXT_ARCHIVE_MAX_BYTES, TEXT_ARCHIVE_MAX_ENTRY_BYTES,
    TEXT_ARCHIVE_MAX_EXTRACTED_BYTES, TEXT_FOLDER_ZIP_MAX_BYTES, TEXT_FORMAT_MAX_OUTPUT_BYTES,
    TEXT_FORMAT_MAX_UPLOAD_BYTES,
};

mod process;
pub use process::*;
mod global;
pub use global::*;
mod form;
use form::*;
pub(crate) use form::{remove_managed_tls_files, settings_from_form, split_size_display};
mod plugins;
use plugins::*;
mod overrides;
pub(crate) use overrides::build_override_displays;
use overrides::*;
mod page_form;
use page_form::*;
mod editor;
use editor::*;
mod save;
mod save_form;
use save::*;
use save_form::*;
