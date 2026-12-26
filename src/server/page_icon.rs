//! Material Symbols helpers for the page shell: the icon markup table split
//! by responsibility so no single function grows without bound.

/// Icon span markup for a known key, or an empty string.
pub(super) fn icon(name: &str) -> &'static str {
    ui_icon(name).or_else(|| content_icon(name)).unwrap_or("")
}

/// Navigation, chrome and toolbar icons.
fn ui_icon(name: &str) -> Option<&'static str> {
    Some(match name {
        "search" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"search\" aria-hidden=\"true\"></span>"
        }
        "add" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"add\" aria-hidden=\"true\"></span>"
        }
        "chevron" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"chevron_right\" aria-hidden=\"true\"></span>"
        }
        "folder" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"folder\" aria-hidden=\"true\"></span>"
        }
        "file" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"draft\" aria-hidden=\"true\"></span>"
        }
        "code" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"code\" aria-hidden=\"true\"></span>"
        }
        "download" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"download\" aria-hidden=\"true\"></span>"
        }
        "image" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"image\" aria-hidden=\"true\"></span>"
        }
        "print" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"print\" aria-hidden=\"true\"></span>"
        }
        "close" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"close\" aria-hidden=\"true\"></span>"
        }
        "copy" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"content_copy\" aria-hidden=\"true\"></span>"
        }
        "check" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"check\" aria-hidden=\"true\"></span>"
        }
        "more" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"more_vert\" aria-hidden=\"true\"></span>"
        }
        "more-horiz" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"more_horiz\" aria-hidden=\"true\"></span>"
        }
        "info" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"info\" aria-hidden=\"true\"></span>"
        }
        "home" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"home\" aria-hidden=\"true\"></span>"
        }
        "panel" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"menu\" aria-hidden=\"true\"></span>"
        }
        "palette" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"palette\" aria-hidden=\"true\"></span>"
        }
        "sun" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"light_mode\" aria-hidden=\"true\"></span>"
        }
        "moon" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"dark_mode\" aria-hidden=\"true\"></span>"
        }
        "monitor" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"computer\" aria-hidden=\"true\"></span>"
        }
        "arrow-left" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"arrow_back\" aria-hidden=\"true\"></span>"
        }
        "book" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"visibility\" aria-hidden=\"true\"></span>"
        }
        "lock" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"lock\" aria-hidden=\"true\"></span>"
        }
        "file-search" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"find_in_page\" aria-hidden=\"true\"></span>"
        }
        "external" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"open_in_new\" aria-hidden=\"true\"></span>"
        }
        "shield" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"verified_user\" aria-hidden=\"true\"></span>"
        }
        _ => return None,
    })
}

/// File-type and content metadata icons.
fn content_icon(name: &str) -> Option<&'static str> {
    Some(match name {
        "file-code" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"code_blocks\" aria-hidden=\"true\"></span>"
        }
        "description" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"description\" aria-hidden=\"true\"></span>"
        }
        "database" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"database\" aria-hidden=\"true\"></span>"
        }
        "translate" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"translate\" aria-hidden=\"true\"></span>"
        }
        "format_list_numbered" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"format_list_numbered\" aria-hidden=\"true\"></span>"
        }
        "format_align_left" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"format_align_left\" aria-hidden=\"true\"></span>"
        }
        "format_list_bulleted" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"format_list_bulleted\" aria-hidden=\"true\"></span>"
        }
        "schedule" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"schedule\" aria-hidden=\"true\"></span>"
        }
        "folder_zip" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"folder_zip\" aria-hidden=\"true\"></span>"
        }
        "html" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"html\" aria-hidden=\"true\"></span>"
        }
        "css" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"css\" aria-hidden=\"true\"></span>"
        }
        "table_chart" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"table_chart\" aria-hidden=\"true\"></span>"
        }
        "picture_as_pdf" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"picture_as_pdf\" aria-hidden=\"true\"></span>"
        }
        "slideshow" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"slideshow\" aria-hidden=\"true\"></span>"
        }
        "data_object" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"data_object\" aria-hidden=\"true\"></span>"
        }
        "music_note" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"music_note\" aria-hidden=\"true\"></span>"
        }
        "movie" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"movie\" aria-hidden=\"true\"></span>"
        }
        "text_fields" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"text_fields\" aria-hidden=\"true\"></span>"
        }
        "markdown" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"markdown\" aria-hidden=\"true\"></span>"
        }
        "article" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"article\" aria-hidden=\"true\"></span>"
        }
        "file_json" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"file_json\" aria-hidden=\"true\"></span>"
        }
        "javascript" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"javascript\" aria-hidden=\"true\"></span>"
        }
        "terminal" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"terminal\" aria-hidden=\"true\"></span>"
        }
        "photo" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"photo\" aria-hidden=\"true\"></span>"
        }
        "error" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"error\" aria-hidden=\"true\"></span>"
        }
        _ => return None,
    })
}
