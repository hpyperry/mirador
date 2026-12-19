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
            "comrak 渲染、URL/协议重写、TOC、代码工具条、行定位、表格与排版增强",
        ),
        vec![
            Contribution::Preview(PreviewKind::Markdown, 700),
            Contribution::Island(IslandKind::Toc),
            Contribution::Island(IslandKind::Code),
            Contribution::Island(IslandKind::LineTarget),
        ],
    )
}
