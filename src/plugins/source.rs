use super::{Contribution, builtin_plugin, descriptor};
use crate::plugin::{ActionKind, IslandKind, Plugin, PluginKind, PreviewKind};

pub(super) fn plugin() -> Box<dyn Plugin> {
    builtin_plugin(
        descriptor(
            "ext-source",
            "源码查看",
            PluginKind::Builtin,
            &[
                "core.fs",
                "page.shell",
                "page.actions",
                "page.islands",
                "assets",
            ],
            &["ext.source"],
            "源码页：行号、高亮、按需加载、页内查找与轻量模式；支持格式化。",
        ),
        vec![
            Contribution::Preview(PreviewKind::Source, 100),
            Contribution::Action(ActionKind::HtmlSource),
            Contribution::Island(IslandKind::Source),
            Contribution::Island(IslandKind::Minimap),
        ],
    )
}
