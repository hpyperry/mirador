use super::{builtin_plugin, descriptor};
use crate::plugin::{Plugin, PluginKind};

pub(super) fn plugins() -> Vec<Box<dyn Plugin>> {
    vec![
        builtin_plugin(
            descriptor(
                "core-runtime",
                "核心运行时",
                PluginKind::Core,
                &[],
                &[
                    "core.runtime",
                    "routes",
                    "assets",
                    "page.shell",
                    "page.actions",
                    "page.islands",
                ],
                "提供网页访问、页面外壳与静态资源，并支持禁用 JavaScript 时浏览。",
            ),
            vec![],
        ),
        builtin_plugin(
            descriptor(
                "core-fs",
                "只读文件系统",
                PluginKind::Core,
                &["routes"],
                &["core.fs", "core.encoding", "core.mime"],
                "只读浏览根目录：目录列表、文件读取和下载、编码检测与类型识别。",
            ),
            vec![],
        ),
        builtin_plugin(
            descriptor(
                "core-security",
                "Trust 与安全边界",
                PluginKind::Core,
                &["core.runtime"],
                &["core.trust", "core.csp", "core.path"],
                "Trust、安全级别、安全模式与路径边界的校验。",
            ),
            vec![],
        ),
        builtin_plugin(
            descriptor(
                "core-navigation",
                "全站导航",
                PluginKind::Core,
                &["core.fs"],
                &["core.navigation"],
                "全站目录树、面包屑和返回首页。",
            ),
            vec![],
        ),
        builtin_plugin(
            descriptor(
                "core-search",
                "搜索",
                PluginKind::Core,
                &["core.fs"],
                &["core.search"],
                "文件名与正文搜索，支持按目录筛选。",
            ),
            vec![],
        ),
        builtin_plugin(
            descriptor(
                "core-settings",
                "设置与配置",
                PluginKind::Core,
                &["core.runtime"],
                &["core.settings"],
                "命令行参数、配置保存、TLS、安全级别与重启。",
            ),
            vec![],
        ),
        builtin_plugin(
            descriptor(
                "core-shell",
                "外观与响应式外壳",
                PluginKind::Core,
                &[
                    "core.runtime",
                    "core.fs",
                    "core.search",
                    "core.navigation",
                    "core.settings",
                ],
                &["core.appearance", "core.layout"],
                "主题与配色、响应式布局、返回顶部与滚动条。",
            ),
            vec![],
        ),
    ]
}
