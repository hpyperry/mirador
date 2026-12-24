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
            "为源码与 Markdown 代码块提供语法高亮；关闭后显示为纯文本。",
        ),
        vec![
            Contribution::Service(ServiceKind::Highlight),
            Contribution::Asset(AssetKind::HighlightCss),
            Contribution::Asset(AssetKind::HighlightJs),
        ],
    )
}
