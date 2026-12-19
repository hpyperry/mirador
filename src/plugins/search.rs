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
            "扫描可识别文本与 Markdown 正文、按检测编码解码并返回行命中；关闭后基础搜索只匹配文件名",
        ),
        vec![Contribution::Service(ServiceKind::ContentSearch)],
    )
}
