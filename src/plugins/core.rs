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
                "HTTP/TLS 监听、路由与资源宿主、页面外壳与岛屿清单、无 JS 降级",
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
                "根目录夹紧与路径安全、目录列表、文件读取/下载、MIME 嗅探与编码检测",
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
                "Trust 拦截面、一次性令牌、CSP 四档、safe 模式、路径与 symlink 边界",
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
                "文件夹树、分层预载、按需展开、返回主页与面包屑",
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
                "文件名与文本内容搜索、当前目录优先、分批游标、目录过滤",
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
                "命令行参数、持久化配置、TLS、安全级别、重启",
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
                "Material 3 主题三态、响应式布局、固定主岛、回顶、滚动条与图标",
            ),
            vec![],
        ),
    ]
}
