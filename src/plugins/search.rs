use super::{Contribution, builtin_plugin, descriptor};
use crate::plugin::{Plugin, PluginKind, ServiceKind};

pub(super) fn plugin() -> Box<dyn Plugin> {
    builtin_plugin(
        descriptor(
            "ext-search-content",
            "内容搜索",
            PluginKind::Builtin,
            &["core.fs"],
            &["search.content"],
            "搜索文本与 Markdown 正文并定位到行；关闭后只按文件名搜索。",
        ),
        vec![Contribution::Service(ServiceKind::ContentSearch)],
    )
}
