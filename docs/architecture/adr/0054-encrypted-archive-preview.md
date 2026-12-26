# 加密 ZIP / 7z：按密码预览与进程内解锁会话

- Status: accepted（2026-12-23，#215；修订 ADR 0016 中“加密包整包拒绝”的口径）
- Date: 2026-12-23
- 相关：F-137、[ADR 0016](0016-archive-virtual-paths.md)、[压缩包夹具](../../../tests/fixtures/archives/README.md)

## 背景

用户口径（2026-12-23）：ZIP 和 7z 加密包都要能按密码预览；每次进入/刷新都弹窗
输入密码；用官方或成熟方案，不手写加密；密码不写入 profile / 设置 / 日志 / URL；
错误密码要明确提示且不泄漏内容；嵌套加密层分别询问；原有解压预算、LRU、路径安全
与 `--safe` 都不变。

## 决定

### 1. 支持范围与库

- ZIP：`zip` 9 的 `aes-crypto` 特性（AES-256 AE-1/AE-2 + PBKDF2/HMAC）与内置
  ZipCrypto；只对加密条目调用 `by_index_decrypt`（普通条目自动忽略密码）。
- 7z：`sevenz-rust2` 的 AES-256，支持加密文件头（`-mhe=on`）与仅数据加密
  （`-mhe=off`）。
- 不手写加密、密钥派生或 HMAC；不引入第二套 ZIP/7z 解码器。
- 部分条目加密的 ZIP 按**整包加密**处理：先扫描所有加密标记，任一加密条目就要求
  密码；解锁前不写出/不列出任何条目（明文条目也不可见），正确密码后明文与加密条目
  都可读。一个 ZIP 的加密条目共用一个密码。
- 多卷 ZIP（EOCD 多盘标记）、损坏包、错误密码分别报格式/损坏/密码错误，不误报；
  损坏加密包不会显示密码弹窗，也不会被说成“密码错误”。
- 解压仍走 `ArchiveStore`：0700 私有临时根、每层独立预算（200 MB / 1 GB / 2 万条 /
  100 MB）、LRU 4 GB、路径校验、`--safe` 隐藏全部不变。缓存键在
  `(路径, mtime, size)` 之外加入密码的域分隔 SHA-256 指纹；明文密码不进入
  `CacheKey`/Debug，也不出现在解压目录名里。

### 2. 密码只走 POST 体与进程内存

- 解锁端点：`POST /_archive?__mirador=archive`（内部标记规则同 `/_format` 等）。
  字段 `path`（已解码的相对目标路径）、`query`（目标查询串）、`password` 都在
  `application/x-www-form-urlencoded` 请求体里；URL、access log、profile、设置、
  Cookie 中都没有密码。响应按 `Accept: application/json` 返回 JSON（弹窗岛），
  否则返回 HTML/303（无 JS 原生表单）。
- Cookie `mirador_archive_unlock` 只保存不透明随机会话 id（`HttpOnly; SameSite=Lax;
  Path=/`，TLS 下加 `Secure`），不存密码。
- `ArchiveUnlocks` 是进程内、按会话 id 索引的授权表：每个会话保存
  `ArchivePath -> Zeroizing<String>`；30 分钟无操作过期，最多 32 个会话；撤销/过期
  即 drop 并清零密码副本。
- 同一会话里，已解锁的层在缓存被 LRU 淘汰后可用内存里的密码重解压；缓存命中也仍
  必须经过解锁会话或重新输入密码，缓存本身不能绕过弹窗。

### 3. 每次进入/刷新重新询问

服务端在 `handle_archive` 入口执行 `apply_entry_gate`（仅对带会话 Cookie 的文档
请求）：

| 请求 | 判定 | 行为 |
|---|---|---|
| 同包内链接点击（Referer 同源且位于该压缩包虚拟路径下） | 站内导航 | 复用会话，只询问尚未解锁的内层 |
| 解锁 POST 成功后的首个文档请求（JS 跳转或原生表单 303） | 一次性 `entry pass` | 放行并消费 |
| 刷新（`Cache-Control: max-age=0` / `no-cache`、`Pragma: no-cache`） | 重新进入 | 撤销整个会话，从最外层重问 |
| 直接输入地址 / 新标签 / 外部链接（无同包 Referer） | 重新进入 | 撤销会话，从最外层重问 |
| 图片、样式、脚本、XHR/fetch 等子资源 | `Sec-Fetch-Dest != document` | 复用会话；缺失 `Sec-Fetch-Dest` 的非浏览器请求按文档处理，不绕过 |
| 第二 origin 的文档请求 | 跨 origin，Referer 无路径 | 只认一次性 entry pass；否则 403 纯文本，不渲染内容/弹窗 |

- 浏览器刷新信号是 UX 策略而非安全边界；安全边界是“正确密码才创建的进程内会话”。
  攻击者若已拿到会话 Cookie，本就拥有该浏览器的解锁能力；即使伪造请求绕过“刷新
  重问”，也拿不到未授权的内容。
- 嵌套层：`walk_archive` 每加载一层就按真实归档路径查会话；缺失时 `load_archive`
  设置 `pending` 并返回下一层的密码弹窗；一个 POST 只消费一个候选密码，因此外层
  解锁后内层继续弹窗，直至全部解锁。刷新时整会话撤销，从最外层重新问起。
- 第二 origin 的交接：主 origin 的未信任 HTML 在 302 前给会话设置一次性 entry pass；
  源码页的“预览”对这一类 HTML 也改走主 origin 再 302。未信任根下 HTML 的加密解锁
  因此仍可用，且直接访问第二 origin 不会泄漏内容。

### 4. 弹窗与错误

- 密码页是完整 mirador 外壳 + `<dialog id="archive-unlock-dialog" open>`（服务端
  不含任何包内条目名/正文）；`archive` 岛（`web/src/islands/archive.ts`）把它升级
  为 `showModal()`、聚焦密码框、拦截 Escape/遮罩点击回取消地址。
- 空密码在客户端校验并显示在弹窗内；错误密码由服务端返回 401 JSON（表单路径重新
  渲染同一弹窗），错误信息 `密码不正确，或加密数据已损坏。 请重新输入密码；如果仍然失败，压缩包可能已经损坏。` 显示在
  `role="alert"` 的弹窗内，弹窗保持打开、焦点回到密码框、不显示任何内容、地址栏
  不变。
- 密码输入 `type=password`、`autocomplete=off`、`aria-required`（不依赖原生
  `required`，以便提交时把空密码错误留在弹窗内）。无 JS 时 `<dialog open>` + 原生
  form POST 仍可用。
- 取消链接回到外层压缩包根（嵌套时）或压缩包所在的真实父目录（最外层时）。

## 后果与边界

- 进入压缩包后首次加载 `/_archive`、解密缓存指纹与多一层 CGI 式密码流，换来无需
  在客户端保存密码、不污染 URL/日志/profile、逐层独立询问与刷新即失效。
- 进入内层或刷新后需要重新输入密码是预期行为；同一页面内的目录/文件/图片/下载不受
  影响。
- 不做“下次自动填写”、不做密码管理器集成、不做服务端记住的长期密钥；浏览器自身
  的密码管理器行为不在 mirador 控制范围（`autocomplete=off` 仅降低触发概率）。
- ZipCrypto 是传统弱加密（1/256 误接受、无认证），只用于兼容旧包；推荐 AES-256 ZIP
  与 7z AES-256。ZIP 不同条目使用不同密码不支持，会按错误密码处理。
- 多卷 ZIP 仍不支持（单文件内 EOCD 多盘标记会报格式错误）；真实分卷没有夹具。
