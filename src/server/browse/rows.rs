use super::super::routing::file_link_scene;
use super::*;

async fn file_row_for_entry(
    state: &AppState,
    dir_path: &Path,
    rel: &str,
    name: &str,
    metadata: &std::fs::Metadata,
    archive_at_limit: bool,
    inside_archive: bool,
) -> String {
    // FIFOs and other non-regular entries must not be opened just to classify
    // their preview type; their row still renders, without a loading scene.
    if !metadata.is_file() {
        return file_row_html(state, rel, name, metadata, None);
    }
    let scene = file_link_scene(state, &dir_path.join(name), !archive_at_limit).await;
    let scene = if inside_archive {
        scene.map(|_| "extract")
    } else {
        scene
    };
    file_row_html(state, rel, name, metadata, scene)
}

pub(super) async fn dir_rows_html(
    state: &AppState,
    path: &Path,
    rel: &str,
    entries: &[(bool, String, std::fs::Metadata)],
    can_zip: bool,
    archive_at_limit: bool,
    inside_archive: bool,
) -> String {
    let mut rows = String::new();
    for (is_dir, name, metadata) in entries {
        if *is_dir {
            rows.push_str(&dir_row_html(rel, name, metadata, can_zip, inside_archive));
        } else {
            let row = file_row_for_entry(
                state,
                path,
                rel,
                name,
                metadata,
                archive_at_limit,
                inside_archive,
            )
            .await;
            rows.push_str(&row);
        }
    }
    rows
}
