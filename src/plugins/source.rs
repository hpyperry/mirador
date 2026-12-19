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
            "源码页头、行号与高亮、分块懒加载、minimap、页内查找、轻量模式；按 format 能力显示格式化入口",
        ),
        vec![
            Contribution::Preview(PreviewKind::Source, 100),
            Contribution::Action(ActionKind::HtmlSource),
            Contribution::Island(IslandKind::Source),
            Contribution::Island(IslandKind::Minimap),
        ],
    )
}
