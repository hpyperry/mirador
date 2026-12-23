/* mirador 4.2.0 原型 · 设置页与逐项 `?` 说明内容
   - 所有默认值/范围/行为取自 main 51f20a7 的 cli.rs / limits.rs / settings_ui.rs / docs/manual。
   - “建议”是 UX 建议值，不是产品硬限制；已在 README 标为待用户确认。
   - 值里的 `backtick` 在渲染时转成 <code>。 */
window.PROTO_SETTINGS = {
  sections: [
    {
      id: 'service',
      title: '服务',
      desc: '监听地址、端口、HTML 第二 origin 与根目录',
      defaultOpen: true,
      fields: [
        {
          id: 'host', type: 'select', label: '监听范围', value: '127.0.0.1',
          options: [
            { value: '127.0.0.1', label: '仅本机（127.0.0.1）' },
            { value: '0.0.0.0', label: '所有网卡（0.0.0.0）' }
          ],
          help: {
            title: '监听范围',
            meaning: '决定 mirador 在哪个网络地址上接受连接。选「仅本机」时只有这台电脑能打开；选「所有网卡」后，同一局域网内的手机或同事也能访问。',
            facts: [['默认', '仅本机（127.0.0.1）'], ['建议', '保持仅本机，确需局域网访问时再改']],
            example: '用手机看同一份文档：改成「所有网卡」，再用 `http://你的局域网 IP:8000` 打开。',
            note: 'mirador 没有登录。开放局域网前先确认根目录不含敏感文件；能访问端口就能浏览。'
          }
        },
        {
          id: 'port', type: 'text', label: '监听端口', value: '8000', inputMode: 'numeric',
          help: {
            title: '监听端口',
            meaning: 'mirador 主站点监听的端口；目录、预览、搜索和下载都走这个端口。',
            facts: [['默认', '8000'], ['建议', '8000；被占用时交给“端口回退次数”继续尝试']],
            example: '8000 被别的服务占用时，回退次数 10 会依次尝试 8001–8010；设置页「运行状态」显示实际生效的端口。',
            note: '小于 1024 的端口通常需要管理员权限；保存后重启生效。'
          }
        },
        {
          id: 'port_tries', type: 'text', label: '端口回退次数', value: '10', inputMode: 'numeric',
          help: {
            title: '端口回退次数',
            meaning: '监听端口被占用时，向后最多再尝试多少个相邻端口。',
            facts: [['默认', '10'], ['建议', '0–20；不想自动换端口就填 0']],
            example: '8000 被占用、回退次数为 10 → 尝试 8001…8010；都被占用才启动失败。',
            note: '只影响启动时；运行中不会切换端口。0 表示不自动回退。'
          }
        },
        {
          id: 'html_port', type: 'text', label: 'HTML 第二 origin 端口', value: '', placeholder: '留空自动（主端口 + 1）',
          help: {
            title: 'HTML 第二 origin 端口',
            meaning: '未信任根目录下的 HTML 会在第二个 origin 中打开，避免它读取主站点的页面与数据。这里填第二 origin 的起始端口。',
            facts: [['默认', '留空自动：主端口 + 1'], ['建议', '留空自动']],
            example: '主端口 8000 → 第二 origin 从 8001 开始；被占用时最多再顺延尝试 10 个端口。',
            note: '信任根或开启安全模式时不会启动第二 origin；反向代理要单独转发这个端口。'
          }
        },
        {
          id: 'settings_port', type: 'text', label: '设置页端口', value: '', placeholder: '留空自动（主端口 + 2）',
          help: {
            title: '设置页端口',
            meaning: '设置页用独立 origin 承载；保存、重启和 Profile 操作只在这个端口上发生，与正文浏览隔离。',
            facts: [['默认', '留空自动：主端口 + 2'], ['建议', '留空自动']],
            example: '主端口 8000 → 设置页默认 8002。反向代理时可以只对外暴露 8000，把设置端口留在本机。',
            note: '设置页链接从终端运行 `mirador settings-link <运行码>` 获取，是一次性入口。'
          }
        },
        {
          id: 'root', type: 'text', label: '根目录', value: '/Users/lin/Documents/资料库',
          help: {
            title: '根目录',
            meaning: 'mirador 对外提供的根目录；只有这个目录里的文件会被浏览、搜索和导出。',
            facts: [['默认', '启动时所在的目录'], ['建议', '单独放一个只读资料目录']],
            example: '`/Users/lin/Documents/资料库`。保存后写入 Profile，**重启**才切换；当前运行仍使用旧根目录。',
            note: '换根目录后，Trust 与安全级别按新根目录在 `trust.toml` 中的既有配置重新判定。'
          }
        }
      ]
    },
    {
      id: 'content',
      title: '内容与预览',
      desc: '安全模式、预览上限、压缩包嵌套、搜索、Trust 与安全级别',
      defaultOpen: true,
      fields: [
        {
          id: 'safe', type: 'check', label: '安全模式（只预览 Markdown、图片与 HTML 源码）', checked: false,
          help: {
            title: '安全模式',
            meaning: '只放行 Markdown、图片与 HTML 源码；压缩包、文本、源码等不列出也不可访问。HTML 只给源码，不在浏览器里执行。',
            facts: [['默认', '关闭'], ['建议', '浏览来源不明的目录时开启']],
            example: '打开下载目录里的笔记：开启后只读 `.md`、图片和 HTML 源码，不执行脚本、不解压压缩包。',
            note: '安全模式下压缩包不可见，搜索范围也缩小；保存后重启生效。'
          }
        },
        {
          id: 'max_preview', type: 'size', label: '预览上限（max-preview）', value: '20', unit: 'M',
          help: {
            title: '预览上限（max-preview）',
            meaning: '超过这个大小后，Markdown 不再渲染，而是直接显示轻量源码；源码页同时关闭语法高亮、页内查找与行锚点。',
            facts: [['默认', '20 MB'], ['建议', '20–64 MB；追求流畅就保持默认'], ['0 的含义', '不限制']],
            example: '一份 40 MB 的日志：默认会直接以轻量源码打开，页面不卡；确实需要高亮和行锚点再调到 64 MB。',
            note: '压缩包内条目同样适用；这个上限不触发强制下载。'
          }
        },
        {
          id: 'archive_max_depth', type: 'text', label: '压缩包最大嵌套深度（1–5）', value: '2', inputMode: 'numeric',
          help: {
            title: '压缩包最大嵌套深度',
            meaning: '最多允许展开几层嵌套压缩包，最外层算第 1 层。',
            facts: [['默认', '2（可进入一层嵌套）'], ['建议', '1–3；范围 1–5']],
            example: '`outer.zip` → 第 1 层；`outer.zip/inner.zip` → 第 2 层。默认 2 就能打开内层；到上限的压缩包只提供下载。',
            note: '每一层独立套用压缩包体积、条目数与解压总量上限；内层只有点到时才解压。'
          }
        },
        {
          id: 'no_search', type: 'check', label: '关闭搜索', checked: false,
          help: {
            title: '关闭搜索',
            meaning: '关闭搜索页以及顶栏、页头里的搜索入口，减少大目录上的扫描开销。',
            facts: [['默认', '关闭（即允许搜索）'], ['建议', '目录特别大、平时只按目录浏览时再关']],
            example: '一个 4 万文件的素材库，平时只点目录、不搜索：关闭后界面更专注；要用时再重启打开。',
            note: '搜索本身按批扫描（见「搜索」上限），不会一次遍历整个根目录。'
          }
        },
        {
          id: 'trusted', type: 'check', label: '信任当前根目录', checked: true,
          help: {
            title: '信任当前根目录',
            meaning: '信任时 HTML 原文直接在 mirador 的 origin 运行，文件夹打包下载可用；不信任时 HTML 会被隔离到第二 origin，打包下载关闭。',
            facts: [['默认', '跟随该根目录已有的 Trust 配置'], ['建议', '只对自己可控的目录开启']],
            example: '个人笔记库 → 开启；从网上下载的网页素材 → 关闭，HTML 会被隔离到第二 origin 打开。',
            note: '信任的是“内容会不会执行”，不是“谁能访问”。局域网访问范围由「监听范围」控制。'
          }
        },
        {
          id: 'security_level', type: 'select', label: '安全级别（0–3）', value: '0',
          options: [
            { value: '0', label: '0 · Strict' },
            { value: '1', label: '1 · HTTP' },
            { value: '2', label: '2 · Disable' },
            { value: '3', label: '3 · localhost HTTP' }
          ],
          help: {
            title: '安全级别（0–3）',
            meaning: '控制内容安全策略（CSP）的严格程度：0 最严格；1 允许 HTTP 资源；2 关闭 CSP；3 允许 localhost 的 HTTP 资源。',
            facts: [['默认', '0 · Strict'], ['建议', '保持 0；仅在本地开发需要时放宽']],
            example: '文档引用 `http://192.168.1.8/...` 的图片 → 用 1；引用 `http://localhost:3000` → 用 3；2 只用于排障。',
            note: '级别越高越宽松；2 不建议在共享或局域网环境使用。'
          }
        }
      ]
    },
    {
      id: 'export',
      title: '导出',
      desc: '单文件 HTML 与离线包资源上限、页数与深度',
      defaultOpen: false,
      fields: [
        {
          id: 'export_max_bytes', type: 'size', label: '导出资源上限', value: '50', unit: 'M',
          help: {
            title: '导出资源上限',
            meaning: '导出单文件 HTML 时，内嵌的图片、样式、脚本与链接文档的总大小上限。',
            facts: [['默认', '50 MB'], ['建议', '50–200 MB'], ['0 的含义', '不限制']],
            example: '带 20 张截图的文档：50 MB 足够；想连图带链接一起带走，可调到 200 MB。',
            note: '超出时先在下载前列出未内嵌清单，确认后仍可继续；未内嵌项保留为链接。'
          }
        },
        {
          id: 'export_max_pages', type: 'text', label: '导出最大页数', value: '200', inputMode: 'numeric',
          help: {
            title: '导出最大页数',
            meaning: '单文件 HTML 导出时，最多顺带内嵌多少篇链接文档（根文档不计）。',
            facts: [['默认', '200'], ['建议', '200；知识库较大可到 500'], ['0 的含义', '不限制']],
            example: '300 篇的笔记库：默认内嵌 200 篇，其余保留为链接；想整库带走就调到 500。',
            note: '只影响单文件 HTML；离线包按需打包资源，不走这个篇数上限。'
          }
        },
        {
          id: 'export_max_depth', type: 'text', label: '导出最大深度', value: '16', inputMode: 'numeric',
          help: {
            title: '导出最大深度',
            meaning: '单文件 HTML 从根文档沿链接向内嵌的最大层数；根文档算第 0 层。',
            facts: [['默认', '16'], ['建议', '16；目录层级很深时可到 32'], ['0 的含义', '不限制']],
            example: '根文档 → A → B → C：默认 16 层足以覆盖普通 docs 目录。',
            note: '同一篇文档只内嵌一次（按规范化路径去重）；超限的文档以链接保留。'
          }
        }
      ]
    },
    {
      id: 'limits',
      title: '资源限制',
      desc: '压缩包、搜索、文件夹打包与格式化的资源上限',
      defaultOpen: false,
      intro: '以下资源上限都必须是大于 0 的整数（0 不表示不限制）；大小类字段用数值 + B/K/M/G 单位填写。保存后需重启才生效。',
      groups: [
        {
          title: '压缩包',
          fields: [
            {
              id: 'archive_max_bytes', type: 'size', label: '压缩包最大体积', value: '200', unit: 'M',
              help: {
                title: '压缩包最大体积',
                meaning: '单个压缩包文件本身的大小上限；超过后不会解压预览，只提供原文件下载。',
                facts: [['默认', '200 MB'], ['建议', '200 MB – 2 GB']],
                example: '一个 1.2 GB 的设计素材包 → 调到 2 GB；只看代码压缩包，保持 200 MB 即可。',
                note: '必须大于 0（0 不是不限制）· 支持 B/K/M/G（1024 进制）· 保存后重启生效。'
              }
            },
            {
              id: 'archive_max_extracted_bytes', type: 'size', label: '压缩包解压后总量上限', value: '1', unit: 'G',
              help: {
                title: '压缩包解压后总量上限',
                meaning: '一个压缩包解压后的总大小上限，用来挡住“小包炸开成大目录”的压缩炸弹。',
                facts: [['默认', '1 GB'], ['建议', '1–4 GB']],
                example: '200 MB 的素材包解压后有 1.8 GB → 调到 2 GB；普通代码包 1 GB 绰绰有余。',
                note: '每一层嵌套压缩包独立计算；必须大于 0 · 保存后重启生效。'
              }
            },
            {
              id: 'archive_max_entries', type: 'text', label: '压缩包最多条目数', value: '20000', inputMode: 'numeric',
              help: {
                title: '压缩包最多条目数',
                meaning: '一个压缩包最多允许多少个条目（文件 + 目录）。',
                facts: [['默认', '20000'], ['建议', '20000–100000']],
                example: '打包了 `node_modules` 的压缩包可能有 5 万条 → 调到 100000；文档包 20000 足够。',
                note: '条目数包含目录；超出整包不展开 · 必须大于 0 · 保存后重启生效。'
              }
            },
            {
              id: 'archive_max_entry_bytes', type: 'size', label: '压缩包单条目大小上限', value: '100', unit: 'M',
              help: {
                title: '压缩包单条目大小上限',
                meaning: '解压出的单个文件大小上限。',
                facts: [['默认', '100 MB'], ['建议', '100–500 MB']],
                example: '压缩包里有一个 300 MB 的视频 → 调到 500 MB；只是看文档保持 100 MB。',
                note: '超过上限的包会拒绝展开；必须大于 0 · 保存后重启生效。'
              }
            },
            {
              id: 'archive_cache_bytes', type: 'size', label: '压缩包解压缓存上限', value: '4', unit: 'G',
              help: {
                title: '压缩包解压缓存上限',
                meaning: '解压缓存（在系统临时目录）的总大小上限。超出后按最近最少使用（LRU）淘汰旧缓存，下次再看会重新解压。',
                facts: [['默认', '4 GB'], ['建议', '4–16 GB']],
                example: '经常翻几个大素材包，且临时盘空间充足 → 调到 8 GB，减少重复解压。',
                note: '只是缓存，清掉不会丢原文件；仍受临时目录磁盘空间限制。'
              }
            }
          ]
        },
        {
          title: '搜索',
          fields: [
            {
              id: 'search_scan_files', type: 'text', label: '搜索单批最多扫描文件数', value: '2000', inputMode: 'numeric',
              help: {
                title: '搜索单批最多扫描文件数',
                meaning: '搜索每批最多扫描多少个文件。达到上限就先返回已有结果，底部「继续搜索」接着扫。',
                facts: [['默认', '2000'], ['建议', '2000–5000']],
                example: '4 万文件的笔记库：默认要多次「继续搜索」；调到 5000 后每次等更久，但点击更少。',
                note: '不是总数上限；单批扫描文件数硬上限 1000 万 · 保存后重启生效。'
              }
            },
            {
              id: 'search_scan_time_ms', type: 'text', label: '搜索单批扫描时间上限（毫秒）', value: '1200', inputMode: 'numeric',
              help: {
                title: '搜索单批扫描时间上限',
                meaning: '搜索每批最长扫描多少毫秒；到时间就先返回已有结果，避免一次请求等太久。',
                facts: [['默认', '1200 毫秒'], ['建议', '800–2000 毫秒']],
                example: '大文件多时默认约 1.2 秒一批；想少点几次「继续搜索」可调到 2000，但每次要等更久。',
                note: '与“最多扫描文件数”谁先到算谁；硬上限 1 小时 · 保存后重启生效。'
              }
            },
            {
              id: 'search_max_groups', type: 'text', label: '搜索结果最多组数', value: '40', inputMode: 'numeric',
              help: {
                title: '搜索结果最多组数',
                meaning: '每批最多返回多少个文件分组。',
                facts: [['默认', '40'], ['建议', '30–60']],
                example: '搜「配置」命中 120 个文件：默认先给 40 个分组，「继续搜索」再看下一批。',
                note: '影响结果首屏长度；硬上限 10000 · 保存后重启生效。'
              }
            },
            {
              id: 'search_max_hits', type: 'text', label: '搜索结果最多条数', value: '200', inputMode: 'numeric',
              help: {
                title: '搜索结果最多条数',
                meaning: '每批最多返回多少条结果（所有分组加起来）。',
                facts: [['默认', '200'], ['建议', '100–300']],
                example: '结果很密时，默认最多 200 条；继续搜索再看后面的。',
                note: '硬上限 100000 · 与单文件条数分开计算 · 保存后重启生效。'
              }
            },
            {
              id: 'search_hits_per_file', type: 'text', label: '搜索单文件最多条数', value: '5', inputMode: 'numeric',
              help: {
                title: '搜索单文件最多条数',
                meaning: '同一个文件最多显示多少条内容命中。',
                facts: [['默认', '5'], ['建议', '3–10']],
                example: '某篇长文档命中「部署」80 次：默认只列前 5 条，避免一个文件刷满结果页。',
                note: '文件名命中不受此限制；硬上限 10000 · 保存后重启生效。'
              }
            }
          ]
        },
        {
          title: '文件夹打包',
          fields: [
            {
              id: 'folder_zip_max_bytes', type: 'size', label: '文件夹打包临时 zip 上限', value: '256', unit: 'M',
              help: {
                title: '文件夹打包临时 zip 上限',
                meaning: '把文件夹打包下载时，生成的临时 zip 大小上限（单包与临时文件总量）。',
                facts: [['默认', '256 MB'], ['建议', '256 MB – 1 GB']],
                example: '要整包下载约 600 MB 的素材文件夹 → 调到 1 GB；超过会提示“文件夹过大，无法打包下载”。',
                note: '只在可信根且非安全模式可用；按原始文件累计 · 必须大于 0 · 保存后重启生效。'
              }
            }
          ]
        },
        {
          title: '格式化',
          fields: [
            {
              id: 'format_max_upload_bytes', type: 'size', label: '格式化器上传上限', value: '256', unit: 'M',
              help: {
                title: '格式化器上传上限',
                meaning: '在设置页上传自带的格式化器可执行文件时，单个文件的大小上限。',
                facts: [['默认', '256 MB'], ['建议', '256 MB']],
                example: '`rustfmt` 通常十几 MB；默认 256 MB 足够覆盖常见工具。',
                note: '只影响“上传格式化器”，和源码文件大小无关 · 必须大于 0 · 保存后重启生效。'
              }
            },
            {
              id: 'format_max_output_bytes', type: 'size', label: '格式化输出上限', value: '32', unit: 'M',
              help: {
                title: '格式化输出上限',
                meaning: '系统格式化器（rustfmt、gofmt 等）单次输出的最大字节数，防止异常工具吐出超大结果。',
                facts: [['默认', '32 MB'], ['建议', '32–64 MB']],
                example: '格式化一份 20 MB 的生成代码，输出可能超过 32 MB → 调到 64 MB。',
                note: '超过后本次格式化失败并保留原文；必须大于 0 · 保存后重启生效。'
              }
            },
            {
              id: 'format_max_concurrency', type: 'text', label: '格式化并发数（1–16）', value: '2', inputMode: 'numeric',
              help: {
                title: '格式化并发数',
                meaning: '同时运行的“系统格式化器”进程数上限。',
                facts: [['默认', '2'], ['建议', '1–2（笔记本）；2–4（工作站）']],
                example: '多人同时格式化大文件时，2 个并发够用；想让机器更安静就填 1。',
                note: '范围 1–16；内置 Prettier 在浏览器 Worker 里运行，不计入这个上限。'
              }
            }
          ]
        }
      ]
    },
    {
      id: 'tls',
      title: 'TLS 与诊断',
      desc: 'HTTPS 证书与私钥、移除 TLS、请求日志',
      defaultOpen: false,
      fields: [
        {
          id: 'tls_cert', type: 'path', label: 'TLS 证书', value: '', placeholder: '/path/to/cert.crt', picker: '选择证书',
          help: {
            title: 'TLS 证书',
            meaning: 'HTTPS 证书链文件的路径（PEM）。证书和私钥要同时填写。',
            facts: [['默认', '留空（不启用 HTTPS）'], ['建议', '只在需要 HTTPS 时配置']],
            example: '`/etc/ssl/certs/mirador.pem`；保存并重启后，同端口的 HTTP 请求会自动跳到 HTTPS。',
            note: '只填一个会校验失败；需要同时填写「TLS 私钥」。'
          }
        },
        {
          id: 'tls_key', type: 'path', label: 'TLS 私钥', value: '', placeholder: '/path/to/key.key', picker: '选择私钥',
          help: {
            title: 'TLS 私钥',
            meaning: '与证书配对的私钥文件路径（PEM）。',
            facts: [['默认', '留空（不启用 HTTPS）'], ['建议', '权限设为 600，不要放进站点根目录']],
            example: '`/etc/ssl/private/mirador.key`。',
            note: '保存后重启生效；证书与私钥不匹配时启动会报错。'
          }
        },
        {
          id: 'verbose', type: 'check', label: '输出请求日志', checked: false,
          help: {
            title: '输出请求日志',
            meaning: '把每个请求以日志形式输出到终端，排障时用。',
            facts: [['默认', '关闭'], ['建议', '平时关闭，排障时临时打开']],
            example: '搜索范围不对时打开它，看终端里实际请求了哪个路径、返回了什么。',
            note: '日志可能包含文件路径；分享前先检查。'
          }
        }
      ]
    },
    {
      id: 'plugins',
      title: '插件与能力',
      desc: '核心能力、内容与预览、格式化器的启用状态与开关',
      defaultOpen: false,
      plugins: [
        {
          id: 'markdown', name: 'Markdown 渲染', state: '始终启用', checked: true, locked: true,
          desc: '把 .md / .markdown 渲染为带目录、代码高亮与行定位的页面。',
          help: {
            title: 'Markdown 渲染',
            meaning: '核心能力：把 `.md` / `.markdown` 文档渲染成带目录（TOC）、代码高亮和行定位的页面；关了它 Markdown 会退回纯源码。',
            facts: [['默认', '始终启用'], ['建议', '保持启用']],
            example: '仓库里的 `README.md` 能直接阅读、查看目录并复制代码，靠的就是这项能力。',
            note: '核心插件不能停用；`.mdx` 不在渲染范围，只走源码页。'
          }
        },
        {
          id: 'prettier', name: 'Prettier 格式化', state: '已启用', checked: true, locked: false,
          desc: '在浏览器 Worker 里临时格式化 JSON、CSS、JS、Markdown 等。',
          help: {
            title: 'Prettier 格式化',
            meaning: '内置格式化器：在浏览器 Worker 里对源码做临时排版，只改缩进、换行等空白与排版，不改注释、字符串和 token 内容。',
            facts: [['默认', '启用'], ['建议', '保持启用']],
            example: '一份折行混乱的 JSON 或 CSS：点源码页的「格式化」即可对齐；再点一次回到原文。',
            note: '关闭后，源码页不再显示“格式化”入口；安全模式与轻量源码模式本来就不提供。'
          }
        },
        {
          id: 'rustfmt', name: '系统工具 · rustfmt', state: '已启用', checked: true, locked: false,
          desc: '调用本机的 rustfmt；可在下方指定路径或上传可执行文件。',
          config: {
            id: 'rustfmt_path', type: 'path', label: '可执行文件路径', value: '', placeholder: '/usr/local/bin/rustfmt', picker: '上传可执行文件',
            help: {
              title: 'rustfmt 可执行文件路径',
              meaning: 'mirador 去哪个路径找 `rustfmt`。留空时按启动环境里的 `PATH` 自动探测；也可以点右侧按钮上传一个可执行文件。',
              facts: [['默认', '留空，自动探测 PATH'], ['建议', '已能自动找到就留空；否则填绝对路径']],
              example: '`which rustfmt` → `/usr/local/bin/rustfmt`，把它填进来；上传的文件大小受「格式化器上传上限」限制。',
              note: '改动保存后重启生效；找不到可执行文件时，这个格式化器不会激活。'
            }
          },
          help: {
            title: '系统工具 · rustfmt',
            meaning: '调用本机已安装的 `rustfmt` 来格式化 Rust 源码。mirador 不会自动下载工具；找不到路径时这项能力不会激活。',
            facts: [['默认', '启用；自动探测 PATH'], ['建议', '已安装 rustfmt 时保持启用']],
            example: '`which rustfmt` → `/usr/local/bin/rustfmt`，填进下方路径即可；也可以点「上传可执行文件」。',
            note: '工具运行结果仍会经过“内容保持”校验；输出超过「格式化输出上限」会失败并保留原文。'
          }
        }
      ]
    }
  ]
};
