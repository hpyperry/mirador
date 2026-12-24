use super::{Contribution, builtin_plugin, descriptor};
use crate::plugin::{ActionKind, IslandKind, Plugin, PluginKind};

pub(super) fn plugin() -> Box<dyn Plugin> {
    builtin_plugin(
        descriptor(
            "ext-export",
            "导出",
            PluginKind::Builtin,
            &["ext.markdown", "ext.html", "assets"],
            &["ext.export"],
            "导出图片、PDF、单文件 HTML 与离线包。",
        ),
        vec![
            Contribution::Action(ActionKind::Export),
            Contribution::Island(IslandKind::Export),
        ],
    )
}
