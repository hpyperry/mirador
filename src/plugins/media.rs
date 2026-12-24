use std::path::Path;

use super::{Contribution, builtin_plugin, descriptor};
use crate::plugin::{IslandKind, Plugin, PluginKind, PreviewKind};

pub(super) fn plugin() -> Box<dyn Plugin> {
    builtin_plugin(
        descriptor(
            "ext-media",
            "媒体预览",
            PluginKind::Builtin,
            &["core.fs", "page.islands"],
            &["ext.media"],
            "预览图片与音视频；支持缩放、旋转和全屏。",
        ),
        vec![
            Contribution::Preview(PreviewKind::Media, 600),
            Contribution::Island(IslandKind::Media),
        ],
    )
}

/// 目录行里可以弹出预览岛的媒体类型。文件本身仍按原字节服务。
pub(crate) fn media_kind(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "avif" | "bmp" | "ico" | "svg" => Some("image"),
        "mp4" | "m4v" | "webm" | "ogv" | "mov" => Some("video"),
        "mp3" | "wav" | "ogg" | "oga" | "flac" | "m4a" | "aac" | "opus" => Some("audio"),
        _ => None,
    }
}
