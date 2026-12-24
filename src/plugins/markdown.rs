use super::{Contribution, builtin_plugin, descriptor};
use crate::plugin::{IslandKind, Plugin, PluginKind, PreviewKind};

pub(super) fn plugin() -> Box<dyn Plugin> {
    builtin_plugin(
        descriptor(
            "ext-markdown",
            "Markdown 渲染",
            PluginKind::Builtin,
            &[
                "core.fs",
                "page.shell",
                "page.actions",
                "page.islands",
                "assets",
            ],
            &["ext.markdown"],
            "渲染 Markdown：目录、代码高亮、表格、删除线与行定位。",
        ),
        vec![
            Contribution::Preview(PreviewKind::Markdown, 700),
            Contribution::Island(IslandKind::Toc),
            Contribution::Island(IslandKind::Code),
            Contribution::Island(IslandKind::LineTarget),
        ],
    )
}
