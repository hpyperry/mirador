use super::{Contribution, builtin_plugin, descriptor};
use crate::plugin::{AssetKind, Plugin, PluginKind, ServiceKind};

pub(super) fn plugin() -> Box<dyn Plugin> {
    builtin_plugin(
        descriptor(
            "ext-highlight",
            "语法高亮",
            PluginKind::Builtin,
            &["ext.source", "assets"],
            &["highlight"],
            "为源码页和 Markdown 代码块提供 highlight.js 高亮、Worker 与样式；关闭后不加载高亮资产、不输出语言类，源码仍可读",
        ),
        vec![
            Contribution::Service(ServiceKind::Highlight),
            Contribution::Asset(AssetKind::HighlightCss),
            Contribution::Asset(AssetKind::HighlightJs),
        ],
    )
}
