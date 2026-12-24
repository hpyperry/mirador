use super::{Contribution, builtin_plugin, descriptor};
use crate::plugin::{Plugin, PluginKind, PreviewKind};

pub(super) fn plugin() -> Box<dyn Plugin> {
    builtin_plugin(
        descriptor(
            "ext-archive",
            "压缩包预览",
            PluginKind::Builtin,
            &["core.fs"],
            &["ext.archive"],
            "预览 ZIP、tar、7z 压缩包；支持嵌套与加密压缩包。",
        ),
        vec![Contribution::Preview(PreviewKind::Archive, 900)],
    )
}
