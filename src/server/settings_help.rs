//! Settings field explanations (#224): one `?` trigger and one dialog-style
//! panel per configuration entry.
//!
//! The copy is rendered on the server so every explanation stays reachable
//! without JavaScript (`html.no-js` reveals the panels inline and hides the
//! triggers). `web/src/islands/settings-help.ts` only adds hover, focus,
//! pinned-click, dismissal, focus return and floating/inline positioning; it
//! never fetches content.

use super::*;

/// User-facing copy for one field or plugin explanation.
#[derive(Clone, Default)]
pub(super) struct HelpCopy {
    pub meaning: String,
    pub default: String,
    pub advice: String,
    pub note: String,
    /// Formatter/file-type coverage; only used for formatter plugin cards.
    pub scope: String,
}

struct HelpEntry {
    key: &'static str,
    title: &'static str,
    meaning: &'static str,
    default: &'static str,
    advice: &'static str,
    note: &'static str,
}

const FIELD_HELP: &[HelpEntry] = &[
    HelpEntry {
        key: "host",
        title: "监听范围",
        meaning: "mirador 接受连接的网络地址。「仅本机」只允许本机访问；「对外开放」允许同一局域网的其他设备访问。",
        default: "仅本机（127.0.0.1）",
        advice: "保持仅本机；确需局域网访问时再对外开放",
        note: "无登录认证；对外开放（0.0.0.0）会让局域网设备直接读取整个根目录（含隐藏文件与 .git 路径）。保存后重启生效。",
    },
    HelpEntry {
        key: "port",
        title: "监听端口",
        meaning: "mirador 主站点的监听端口。目录、预览、搜索、下载与导出均通过此端口访问。",
        default: "8000",
        advice: "8000；被占用时由「端口回退次数」决定是否顺延",
        note: "取值范围 0–65535；小于 1024 通常需要管理员权限。页面显示启动时实际绑定的端口（含自动回退/自动分配）；只保存不会改变当前运行，重启后按保存值生效，留空自动的端口保存后仍保持自动。",
    },
    HelpEntry {
        key: "port_tries",
        title: "端口回退次数",
        meaning: "监听端口被占用时，依次尝试后续相邻端口的最大次数。",
        default: "10",
        advice: "0–20；无需自动换端口时填 0",
        note: "0 表示不回退。仅影响启动时的端口选择，运行期间不会切换端口。保存后重启生效。",
    },
    HelpEntry {
        key: "html_port",
        title: "HTML 第二 origin 端口",
        meaning: "未信任根目录中的 HTML 通过独立端口打开，与主站点隔离。此项为该端口，留空时自动分配。",
        default: "留空自动（主端口 +1）",
        advice: "留空自动",
        note: "端口被占用时顺延尝试后续端口；信任根目录或开启安全模式时不启用。保存后重启生效。",
    },
    HelpEntry {
        key: "settings_port",
        title: "设置页端口",
        meaning: "设置页通过独立端口提供，保存、重启与 Profile 操作均在该端口完成。此项为该端口，留空时自动分配。",
        default: "留空自动（主端口 +2）",
        advice: "留空自动",
        note: "设置页不提供主站点入口，需通过 mirador settings-link 生成链接访问。保存后重启生效。",
    },
    HelpEntry {
        key: "root",
        title: "根目录",
        meaning: "mirador 对外提供的根目录。仅此目录内的文件可被浏览、搜索与导出。",
        default: "启动时所在目录",
        advice: "单独的只读资料目录",
        note: "保存后写入 Profile，重启后生效；当前运行仍使用原根目录。更改后 Trust 与安全级别按新根目录的既有配置解析。",
    },
    HelpEntry {
        key: "safe",
        title: "安全模式",
        meaning: "仅提供 Markdown、图片与 HTML 源码；压缩包、文本与源码等文件不可见。HTML 只以源码显示，不在浏览器中执行。",
        default: "关闭",
        advice: "浏览来源不明的目录时开启",
        note: "开启后压缩包不可见，搜索范围相应缩小。保存后重启生效。",
    },
    HelpEntry {
        key: "max_preview",
        title: "预览上限",
        meaning: "超过此大小的 Markdown 不再渲染，改为显示轻量源码；源码页同时关闭语法高亮、页内查找与行锚点。压缩包内条目同样适用。",
        default: "20 MB",
        advice: "20–64 MB；优先流畅时保持默认",
        note: "0 表示不限制。该上限不会触发强制下载。保存后重启生效。",
    },
    HelpEntry {
        key: "archive_max_depth",
        title: "压缩包最大嵌套深度",
        meaning: "可展开的嵌套压缩包最大层数：最外层为第 1 层，默认 2（支持一层嵌套），最多 5。内层包按需逐层解压，达到上限的压缩包按普通文件提供下载。",
        default: "2",
        advice: "1–3；范围 1–5",
        note: "每层独立套用压缩包各项上限。保存后重启生效。",
    },
    HelpEntry {
        key: "no_search",
        title: "关闭搜索",
        meaning: "关闭搜索页以及顶栏、页头的搜索入口。",
        default: "关闭（允许搜索）",
        advice: "目录较大且无需搜索时开启",
        note: "搜索按批进行，不会一次扫描整个根目录。保存后重启生效。",
    },
    HelpEntry {
        key: "trusted",
        title: "信任当前根目录",
        meaning: "信任时，该目录下的 HTML 在主站点无 CSP，脚本直接执行并可读取全站数据；文件夹打包下载与压缩包软链接跟随同步启用。不信任时 HTML 在独立端口隔离打开，文件夹打包下载关闭。",
        default: "跟随该根目录已有的 Trust 配置",
        advice: "仅对自己可控的目录开启",
        note: "信任决定内容是否执行，不是访问控制：未信任时源码与下载仍可读取原文；访问范围由「监听范围」控制。",
    },
    HelpEntry {
        key: "security_level",
        title: "安全级别",
        meaning: "控制内容安全策略（CSP）的严格程度：0 最严格；1 允许加载 HTTP 资源；2 关闭 CSP；3 允许加载 localhost 的 HTTP 资源。",
        default: "0 · Strict",
        advice: "保持 0；仅在本地开发确有需要时放宽",
        note: "级别越高越宽松；2 不建议在共享或局域网环境中使用。保存后重启生效。",
    },
    HelpEntry {
        key: "export_max_bytes",
        title: "导出资源上限",
        meaning: "导出单文件 HTML 时，内嵌的图片、样式、脚本与链接文档的总大小上限。",
        default: "50 MB",
        advice: "50–200 MB",
        note: "0 表示不限制。超出后先列出未内嵌清单，确认后仍可继续，未内嵌项以链接保留。",
    },
    HelpEntry {
        key: "export_max_pages",
        title: "导出最大页数",
        meaning: "单文件 HTML 导出时，最多内嵌的链接文档篇数，不含根文档。",
        default: "200",
        advice: "200；知识库较大时可至 500",
        note: "0 表示不限制。仅影响单文件 HTML，离线包不受此限制。",
    },
    HelpEntry {
        key: "export_max_depth",
        title: "导出最大深度",
        meaning: "单文件 HTML 导出时，从根文档沿链接向内嵌的最大层数，根文档计为第 0 层。",
        default: "16",
        advice: "16；目录层级较深时可至 32",
        note: "0 表示不限制。超限文档以链接保留。",
    },
    HelpEntry {
        key: "archive_max_bytes",
        title: "压缩包最大体积",
        meaning: "单个压缩包文件本身的大小上限。超过后不再解压预览，仅提供原文件下载。",
        default: "200 MB",
        advice: "200 MB – 2 GB",
        note: "必须大于 0（0 不表示不限制）。支持 B/K/M/G 单位。保存后重启生效。",
    },
    HelpEntry {
        key: "archive_max_extracted_bytes",
        title: "压缩包解压后总量上限",
        meaning: "单个压缩包解压后的总大小上限，用于限制解压后体积明显膨胀的压缩包。",
        default: "1 GB",
        advice: "1–4 GB",
        note: "每层嵌套独立计算；必须大于 0（0 不表示不限制）。保存后重启生效。",
    },
    HelpEntry {
        key: "archive_max_entries",
        title: "压缩包最多条目数",
        meaning: "单个压缩包允许包含的最大条目数，条目包含文件与目录。",
        default: "20000",
        advice: "20000–100000",
        note: "超出后整包不展开；必须大于 0（0 不表示不限制）。保存后重启生效。",
    },
    HelpEntry {
        key: "archive_max_entry_bytes",
        title: "压缩包单条目大小上限",
        meaning: "解压出的单个条目大小上限。超过上限的压缩包不会展开。",
        default: "100 MB",
        advice: "100–500 MB",
        note: "必须大于 0（0 不表示不限制）。保存后重启生效。",
    },
    HelpEntry {
        key: "archive_cache_bytes",
        title: "压缩包解压缓存上限",
        meaning: "解压缓存占用的磁盘空间上限。超过上限时自动清理较早的缓存，再次查看时重新解压。",
        default: "4 GB",
        advice: "4–16 GB",
        note: "缓存可随时清理，不影响原压缩包；仍受临时目录磁盘空间限制。必须大于 0（0 不表示不限制）。保存后重启生效。",
    },
    HelpEntry {
        key: "search_scan_files",
        title: "搜索单批最多扫描文件数",
        meaning: "搜索每批最多扫描的文件数。达到上限时先返回已有结果，可通过「继续搜索」继续扫描。",
        default: "2000",
        advice: "2000–5000",
        note: "这是单批上限，不是总数上限。必须大于 0（0 不表示不限制）；硬上限 10000000。保存后重启生效。",
    },
    HelpEntry {
        key: "search_scan_time_ms",
        title: "搜索单批扫描时间上限",
        meaning: "搜索每批的最长扫描时间。达到时间上限时先返回已有结果。",
        default: "1200 毫秒",
        advice: "800–2000 毫秒",
        note: "与「搜索单批最多扫描文件数」任一先达到即结束本批；必须大于 0（0 不表示不限制）；硬上限 3600000 毫秒。保存后重启生效。",
    },
    HelpEntry {
        key: "search_max_groups",
        title: "搜索结果最多组数",
        meaning: "每批搜索最多返回的文件分组数。",
        default: "40",
        advice: "30–60",
        note: "必须大于 0（0 不表示不限制）；硬上限 10000。保存后重启生效。",
    },
    HelpEntry {
        key: "search_max_hits",
        title: "搜索结果最多条数",
        meaning: "每批搜索最多返回的结果条数，为所有分组之和。",
        default: "200",
        advice: "100–300",
        note: "必须大于 0（0 不表示不限制）；硬上限 100000。保存后重启生效。",
    },
    HelpEntry {
        key: "search_hits_per_file",
        title: "搜索单文件最多条数",
        meaning: "同一文件中最多显示的结果条数；文件名匹配不受此限制。",
        default: "5",
        advice: "3–10",
        note: "必须大于 0（0 不表示不限制）；硬上限 10000。保存后重启生效。",
    },
    HelpEntry {
        key: "folder_zip_max_bytes",
        title: "文件夹打包临时 zip 上限",
        meaning: "文件夹打包下载时生成的临时 zip 大小上限。超出后无法打包下载。",
        default: "256 MB",
        advice: "256 MB – 1 GB",
        note: "仅在可信根目录且未开启安全模式时可用；必须大于 0（0 不表示不限制）。保存后重启生效。",
    },
    HelpEntry {
        key: "format_max_upload_bytes",
        title: "格式化器上传上限",
        meaning: "在设置页上传自带的格式化器可执行文件时，单个文件的大小上限。",
        default: "256 MB",
        advice: "256 MB",
        note: "仅影响格式化器上传；必须大于 0（0 不表示不限制）。保存后重启生效。",
    },
    HelpEntry {
        key: "format_max_output_bytes",
        title: "格式化输出上限",
        meaning: "系统格式化器单次输出的最大大小。超出时本次格式化失败并保留原文。",
        default: "32 MB",
        advice: "32–64 MB",
        note: "必须大于 0（0 不表示不限制）。保存后重启生效。",
    },
    HelpEntry {
        key: "format_max_concurrency",
        title: "格式化并发数",
        meaning: "同时运行的系统格式化器进程数上限。",
        default: "2",
        advice: "1–2（笔记本）；2–4（工作站）",
        note: "取值范围 1–16。内置 Prettier 在浏览器中运行，不计入此上限。保存后重启生效。",
    },
    HelpEntry {
        key: "tls_cert_path",
        title: "TLS 证书服务器路径",
        meaning: "HTTPS 证书链文件的服务器路径。需与「TLS 私钥服务器路径」同时填写。",
        default: "留空（不启用 HTTPS）",
        advice: "仅在需要 HTTPS 时配置",
        note: "仅填写证书或私钥任一项时校验失败。可手动填写服务器绝对路径，或选择本机文件上传到当前实例配置目录的 tls/；同时提供时上传文件优先。保存后重启生效。",
    },
    HelpEntry {
        key: "tls_key_path",
        title: "TLS 私钥服务器路径",
        meaning: "与证书配对的私钥文件的服务器路径。",
        default: "留空（不启用 HTTPS）",
        advice: "私钥文件权限设为 600，且不要放在站点根目录内",
        note: "证书与私钥不匹配时启动失败。可手动填写服务器绝对路径，或选择本机文件上传到当前实例配置目录的 tls/；同时提供时上传文件优先。保存后重启生效。",
    },
    HelpEntry {
        key: "tls_clear",
        title: "移除 TLS 配置",
        meaning: "勾选后保存，将清空 TLS 证书与私钥配置，重启后以 HTTP 提供服务。",
        default: "不勾选",
        advice: "仅在不再需要 HTTPS 时勾选",
        note: "上传到实例配置目录的证书与私钥会一并删除；手动填写的外部路径文件保留。保存后重启生效。",
    },
    HelpEntry {
        key: "verbose",
        title: "输出请求日志",
        meaning: "将每个请求输出到终端日志，用于排查访问与路径问题。",
        default: "关闭",
        advice: "平时关闭；排查问题时临时开启",
        note: "日志可能包含文件路径。保存后重启生效。",
    },
];

/// Per-plugin copy for the built-in plugin cards. `default` and `advice`
/// follow the plugin kind; only the meaning and boundary are id-specific.
struct PluginHelpEntry {
    id: &'static str,
    meaning: &'static str,
    note: &'static str,
}

const PLUGIN_HELP: &[PluginHelpEntry] = &[
    PluginHelpEntry {
        id: "core-runtime",
        meaning: "提供 HTTP/TLS 监听、页面外壳与静态资源等运行基础能力。",
        note: "核心能力不可关闭。",
    },
    PluginHelpEntry {
        id: "core-fs",
        meaning: "提供根目录内的目录列表、文件读取与下载、编码检测与类型识别。",
        note: "核心能力不可关闭。",
    },
    PluginHelpEntry {
        id: "core-security",
        meaning: "提供 Trust 拦截、安全级别、安全模式与路径边界检查。",
        note: "核心能力不可关闭。",
    },
    PluginHelpEntry {
        id: "core-navigation",
        meaning: "提供文件夹树、按需展开、面包屑与返回首页。",
        note: "核心能力不可关闭。",
    },
    PluginHelpEntry {
        id: "core-search",
        meaning: "提供文件名与文本内容搜索、按目录范围筛选与分批加载。",
        note: "核心能力不可关闭。",
    },
    PluginHelpEntry {
        id: "core-settings",
        meaning: "提供命令行参数、配置持久化、TLS、安全级别与重启。",
        note: "核心能力不可关闭。",
    },
    PluginHelpEntry {
        id: "core-shell",
        meaning: "提供主题与配色、响应式布局、返回顶部、滚动条与图标。",
        note: "核心能力不可关闭。",
    },
    PluginHelpEntry {
        id: "ext-markdown",
        meaning: "将 .md / .markdown 文档渲染为带目录、代码高亮与行定位的页面。关闭后回退为普通文件预览。",
        note: ".mdx 不在渲染范围内，仅以源码显示。保存后重启生效。",
    },
    PluginHelpEntry {
        id: "ext-search-content",
        meaning: "搜索 Markdown 与文本文件的正文内容，并返回所在行。关闭后仅按文件名搜索。",
        note: "保存后重启生效。",
    },
    PluginHelpEntry {
        id: "ext-archive",
        meaning: "以虚拟目录方式浏览 ZIP、tar 与 7z 压缩包内容。关闭后不再提供压缩包预览。",
        note: "安全模式下不提供压缩包预览。保存后重启生效。",
    },
    PluginHelpEntry {
        id: "ext-html",
        meaning: "提供 HTML 原文预览与未信任根目录的隔离打开方式。",
        note: "保存后重启生效。",
    },
    PluginHelpEntry {
        id: "ext-media",
        meaning: "为目录中的图片、音频与视频提供预览，支持图片缩放旋转与全屏查看。",
        note: "关闭后不再提供媒体预览入口。保存后重启生效。",
    },
    PluginHelpEntry {
        id: "ext-source",
        meaning: "提供源码页、行号与语法高亮、分块加载、页内查找与格式化入口。",
        note: "保存后重启生效。",
    },
    PluginHelpEntry {
        id: "ext-export",
        meaning: "提供图片长图、PDF 打印、单文件 HTML 与离线包导出。",
        note: "保存后重启生效。",
    },
    PluginHelpEntry {
        id: "ext-highlight",
        meaning: "为源码页与 Markdown 代码块提供语法高亮及对应资源。关闭后不加载高亮资源，代码仍可阅读。",
        note: "保存后重启生效。",
    },
    PluginHelpEntry {
        id: "format-prettier",
        meaning: "内置格式化器，在浏览器中完成排版；只调整缩进、换行等空白，不改变注释、字符串与代码内容。",
        note: "关闭后不再使用内置 Prettier 格式化。保存后重启生效。",
    },
    PluginHelpEntry {
        id: "format-prettier-java",
        meaning: "内置格式化器，用于格式化 Java 源码。",
        note: "关闭后不再使用内置 Java 格式化。保存后重启生效。",
    },
];

fn entry(key: &str) -> Option<&'static HelpEntry> {
    FIELD_HELP.iter().find(|entry| entry.key == key)
}

fn help_id(key: &str) -> String {
    format!("settings-help-{key}")
}

/// The `?` trigger button. It is a real button so keyboard and click users can
/// reach the same panel; it only carries the question mark as text.
pub(super) fn trigger(key: &str, label: &str) -> String {
    let id = help_id(key);
    format!(
        "<button type=\"button\" class=\"field-help-trigger\" data-help-trigger=\"{key}\" \
         aria-label=\"查看「{label}」的说明\" aria-haspopup=\"dialog\" aria-expanded=\"false\" \
         aria-controls=\"{id}\" aria-describedby=\"{id}\">?</button>",
        key = escape_html(key),
        label = escape_html(label),
        id = escape_html(&id),
    )
}

/// The explanation panel. `hidden` keeps it out of the page until opened; the
/// `no-js` stylesheet fallback reveals the same content inline when scripts are
/// unavailable.
pub(super) fn panel(key: &str, title: &str, copy: &HelpCopy) -> String {
    let id = help_id(key);
    let scope = if copy.scope.is_empty() {
        String::new()
    } else {
        format!(
            "<p class=\"field-help__scope\"><span class=\"field-help__scope-label\">适用</span>{}</p>",
            escape_html(&copy.scope)
        )
    };
    format!(
        "<div class=\"field-help\" id=\"{id}\" role=\"dialog\" aria-labelledby=\"{id}-title\" hidden>\
         <div class=\"field-help__scroll\">\
         <div class=\"field-help__head\"><span class=\"field-help__badge\" aria-hidden=\"true\">{info}</span>\
         <h4 class=\"field-help__title\" id=\"{id}-title\">{title}</h4>\
         <button class=\"field-help__close\" type=\"button\" aria-label=\"关闭说明\">{close}</button></div>\
         <p class=\"field-help__meaning\">{meaning}</p>{scope}\
         <dl class=\"field-help__facts\"><div><dt>默认</dt><dd>{default}</dd></div><div><dt>建议</dt><dd>{advice}</dd></div></dl>\
         <p class=\"field-help__note\">{info}<span>{note}</span></p>\
         </div></div>",
        id = escape_html(&id),
        info = icon("info"),
        close = icon("close"),
        title = escape_html(title),
        meaning = escape_html(&copy.meaning),
        default = escape_html(&copy.default),
        advice = escape_html(&copy.advice),
        note = escape_html(&copy.note),
    )
}

fn copy_from_entry(entry: &HelpEntry) -> HelpCopy {
    HelpCopy {
        meaning: entry.meaning.to_string(),
        default: entry.default.to_string(),
        advice: entry.advice.to_string(),
        note: entry.note.to_string(),
        scope: String::new(),
    }
}

/// Look up a server-side field's trigger. Keys without a table entry still get
/// a trigger pointing at an empty panel; feature tests assert none exist.
pub(super) fn field_trigger(key: &str) -> String {
    match entry(key) {
        Some(entry) => trigger(key, entry.title),
        None => trigger(key, key),
    }
}

/// Look up a server-side field's explanation panel.
pub(super) fn field_panel(key: &str) -> String {
    match entry(key) {
        Some(entry) => panel(key, entry.title, &copy_from_entry(entry)),
        None => String::new(),
    }
}

fn plugin_meaning_or_note(
    record: &crate::plugin::PluginRecord,
) -> Option<&'static PluginHelpEntry> {
    PLUGIN_HELP
        .iter()
        .find(|entry| entry.id == record.descriptor.id)
}

/// Copy for a plugin card. Built-in cards use the table above; system tools
/// and external manifest plugins are derived from their descriptor so every
/// card has a consistent explanation even when it is not listed statically.
fn plugin_copy(record: &crate::plugin::PluginRecord) -> HelpCopy {
    let descriptor = &record.descriptor;
    let core = descriptor.kind == crate::plugin::PluginKind::Core;
    let mut copy = HelpCopy {
        default: if core { "始终启用" } else { "启用" }.to_string(),
        advice: "保持启用".to_string(),
        ..HelpCopy::default()
    };
    if let Some(entry) = plugin_meaning_or_note(record) {
        copy.meaning = entry.meaning.to_string();
        copy.note = entry.note.to_string();
    } else if let Some(command) = descriptor.id.strip_prefix("format-system-") {
        copy.meaning = format!("调用本机安装的 {command} 格式化源码。mirador 不附带该工具。");
        copy.default = "启用；路径留空时从 PATH 自动探测".to_string();
        copy.advice = format!("已安装 {command} 时保持启用");
        copy.note = "未找到可执行文件时不生效；可在卡片下方配置路径或上传文件。保存后重启生效。"
            .to_string();
    } else {
        copy.meaning = if descriptor.description.trim().is_empty() {
            "外部格式化插件，提供额外的源码格式化能力。".to_string()
        } else {
            format!(
                "外部格式化插件：{}。",
                descriptor.description.trim_end_matches('。')
            )
        };
        copy.advice = "仅启用来源可信的插件".to_string();
        copy.note = "未找到插件命令时不生效。保存后重启生效。".to_string();
    }
    let formatter = descriptor.id == "format-prettier"
        || descriptor.id == "format-prettier-java"
        || descriptor.id.starts_with("format-system-")
        || descriptor.id.starts_with("plugin.");
    if formatter {
        copy.scope = descriptor.description.clone();
    }
    copy
}

/// Trigger and panel for a plugin card (`?` after the plugin name).
pub(super) fn plugin_help(record: &crate::plugin::PluginRecord) -> (String, String) {
    let key = format!("plugin-{}", record.descriptor.id);
    let label = record.descriptor.name.as_str();
    let copy = plugin_copy(record);
    (trigger(&key, label), panel(&key, label, &copy))
}

/// Trigger and panel for a system formatter's path field.
pub(super) fn plugin_path_help(command: &str) -> (String, String) {
    let key = format!("plugin-path-{command}");
    let label = format!("{command} 可执行文件路径");
    let copy = HelpCopy {
        meaning: format!(
            "指定 {command} 可执行文件的服务器绝对路径。留空时从系统 PATH 自动查找；也可在右侧选择本机文件上传。"
        ),
        default: "留空，自动探测 PATH".to_string(),
        advice: "已能自动找到时留空；否则填写绝对路径".to_string(),
        note: "上传文件保存到全局 tools/ 目录并自动填入路径，优先于手动填写；找不到或无法使用时回退内置 Prettier。保存后重启生效。".to_string(),
        scope: String::new(),
    };
    (trigger(&key, &label), panel(&key, &label, &copy))
}
