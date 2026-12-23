/* mirador 4.2.0 原型 · 按功能 loading 场景
   每场景 = 一个 48×48 的“小场景”SVG + 统一卡片上的标题/细节/进度/取消语义。
   动效只改 transform / opacity；`prefers-reduced-motion` 或 html.reduce-motion 下
   动画被关闭，SVG 的基础样式本身就是一张可读的代表帧（不是空白或隐藏元素）。 */
(function () {
  'use strict';

  var svgs = {
    extract:
      '<svg class="scene sc-extract" viewBox="0 0 48 48" aria-hidden="true" focusable="false">' +
        '<ellipse cx="24" cy="42" rx="14" ry="1.8" fill="var(--md-sys-color-primary)" opacity=".16"/>' +
        '<rect x="10" y="22" width="28" height="19" rx="4.5" fill="var(--md-sys-color-primary)"/>' +
        '<g class="ex-item">' +
          '<rect x="16.5" y="13.5" width="15" height="16" rx="2.6" fill="var(--md-sys-color-surface-container-lowest)"/>' +
          '<rect x="19.5" y="17.5" width="9" height="2" rx="1" fill="var(--md-sys-color-primary)"/>' +
          '<rect x="19.5" y="21.5" width="6.5" height="2" rx="1" fill="var(--md-sys-color-primary)" opacity=".55"/>' +
          '<rect x="19.5" y="25.5" width="8" height="2" rx="1" fill="var(--md-sys-color-primary)" opacity=".55"/>' +
        '</g>' +
        '<path d="M10 28.6 Q10 24.4 14.2 24.4 H33.8 Q38 24.4 38 28.6 V36.4 Q38 41 33.4 41 H14.6 Q10 41 10 36.4 Z" fill="var(--md-sys-color-primary)"/>' +
        '<rect x="13.5" y="26.2" width="9" height="1.8" rx=".9" fill="var(--md-sys-color-on-primary)" opacity=".22"/>' +
        '<g fill="var(--md-sys-color-on-primary)" opacity=".66">' +
          '<rect class="ex-tooth ex-tooth-1" x="23.2" y="29.6" width="1.6" height="2.4" rx=".8"/>' +
          '<rect class="ex-tooth ex-tooth-2" x="23.2" y="33.2" width="1.6" height="2.4" rx=".8"/>' +
          '<rect class="ex-tooth ex-tooth-3" x="23.2" y="36.8" width="1.6" height="2.4" rx=".8"/>' +
        '</g>' +
        '<g class="ex-spark" fill="var(--md-sys-color-primary)">' +
          '<circle cx="36.6" cy="11.4" r="1.5"/>' +
          '<circle cx="31.4" cy="7.6" r="1"/>' +
        '</g>' +
      '</svg>',

    format:
      '<svg class="scene sc-format" viewBox="0 0 48 48" aria-hidden="true" focusable="false">' +
        '<g stroke="var(--md-sys-color-tertiary)" stroke-width="1.3" stroke-linecap="round" opacity=".28">' +
          '<line x1="11.6" y1="11" x2="11.6" y2="38"/>' +
          '<line x1="17.6" y1="17" x2="17.6" y2="38" stroke-dasharray="1.6 2.4"/>' +
        '</g>' +
        '<g class="fm-line fm-1"><rect x="11.6" y="12.4" width="21" height="3.4" rx="1.7" fill="var(--md-sys-color-tertiary)"/></g>' +
        '<g class="fm-line fm-2"><rect x="17.6" y="18.8" width="17" height="3.4" rx="1.7" fill="var(--md-sys-color-tertiary)" opacity=".82"/></g>' +
        '<g class="fm-line fm-3"><rect x="17.6" y="25.2" width="23" height="3.4" rx="1.7" fill="var(--md-sys-color-tertiary)" opacity=".82"/></g>' +
        '<g class="fm-line fm-4"><rect x="17.6" y="31.6" width="14" height="3.4" rx="1.7" fill="var(--md-sys-color-tertiary)" opacity=".82"/></g>' +
        '<g class="fm-check">' +
          '<circle cx="38" cy="11.6" r="6.4" fill="var(--md-sys-color-primary)"/>' +
          '<path d="M35.1 11.7 l2 2 l3.7 -4" fill="none" stroke="var(--md-sys-color-on-primary)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>' +
        '</g>' +
        '<g class="fm-glint" stroke="var(--md-sys-color-tertiary)" stroke-width="1.4" stroke-linecap="round">' +
          '<line x1="8.4" y1="18.8" x2="8.4" y2="22.4"/>' +
        '</g>' +
      '</svg>',

    search:
      '<svg class="scene sc-search" viewBox="0 0 48 48" aria-hidden="true" focusable="false">' +
        '<g fill="var(--md-sys-color-on-primary-container)" opacity=".34">' +
          '<rect x="7.6" y="13" width="27" height="3.2" rx="1.6"/>' +
          '<rect x="7.6" y="21" width="22" height="3.2" rx="1.6"/>' +
          '<rect x="7.6" y="29" width="25" height="3.2" rx="1.6"/>' +
        '</g>' +
        '<g fill="var(--md-sys-color-primary)">' +
          '<rect class="se-hit se-hit-1" x="9.4" y="11.8" width="10.6" height="5.6" rx="2.8" opacity=".82"/>' +
          '<rect class="se-hit se-hit-2" x="19" y="19.8" width="8.4" height="5.6" rx="2.8" opacity=".62"/>' +
        '</g>' +
        '<g class="se-lens">' +
          '<circle cx="24.6" cy="24.6" r="6.4" fill="var(--md-sys-color-surface-container-lowest)" fill-opacity=".42" stroke="var(--md-sys-color-primary)" stroke-width="2.2"/>' +
          '<line x1="29.4" y1="29.4" x2="35" y2="35" stroke="var(--md-sys-color-primary)" stroke-width="2.8" stroke-linecap="round"/>' +
          '<path d="M21 22.2 a4.4 4.4 0 0 1 2.4 -1.8" fill="none" stroke="var(--md-sys-color-primary)" stroke-width="1.3" stroke-linecap="round" opacity=".5"/>' +
        '</g>' +
        '<g class="se-spark" fill="var(--md-sys-color-primary)">' +
          '<circle cx="39.2" cy="12.2" r="1.9"/>' +
          '<circle cx="42.6" cy="17.4" r="1"/>' +
        '</g>' +
      '</svg>',

    preview:
      '<svg class="scene sc-preview" viewBox="0 0 48 48" aria-hidden="true" focusable="false">' +
        '<g class="pv-back">' +
          '<rect x="16" y="10.5" width="20" height="27" rx="3.4" fill="var(--md-sys-color-primary)" opacity=".2"/>' +
        '</g>' +
        '<g class="pv-page">' +
          '<rect x="12.5" y="7.5" width="22" height="30" rx="3.4" fill="var(--md-sys-color-surface-container-lowest)" stroke="var(--md-sys-color-primary)" stroke-width="1.5"/>' +
          '<rect x="16.6" y="12.6" width="10.4" height="2.8" rx="1.4" fill="var(--md-sys-color-primary)"/>' +
          '<g fill="var(--md-sys-color-primary)" opacity=".48">' +
            '<rect x="16.6" y="19" width="13.6" height="2" rx="1"/>' +
            '<rect x="16.6" y="23.2" width="11.4" height="2" rx="1"/>' +
            '<rect x="16.6" y="27.4" width="12.4" height="2" rx="1"/>' +
            '<rect x="16.6" y="31.6" width="8.2" height="2" rx="1"/>' +
          '</g>' +
        '</g>' +
        '<g class="pv-corner"><path d="M29 7.5 L34.5 7.5 L34.5 13 Z" fill="var(--md-sys-color-primary)" opacity=".3"/></g>' +
        '<g class="pv-spark" fill="var(--md-sys-color-primary)">' +
          '<circle cx="38" cy="9.4" r="1.7"/>' +
          '<circle cx="40.6" cy="15.2" r="1"/>' +
        '</g>' +
      '</svg>',

    zip:
      '<svg class="scene sc-zip" viewBox="0 0 48 48" aria-hidden="true" focusable="false">' +
        '<ellipse cx="26" cy="42" rx="15" ry="1.8" fill="var(--md-sys-color-primary)" opacity=".14"/>' +
        '<g class="zp-folder">' +
          '<path d="M5 17.4 a3 3 0 0 1 3 -3 h5.4 l2.7 3.2 h8.4 a3 3 0 0 1 3 3 v10.8 a3 3 0 0 1 -3 3 H8 a3 3 0 0 1 -3 -3 z" fill="var(--md-sys-color-tertiary)" opacity=".9"/>' +
          '<rect x="8" y="19.4" width="11" height="1.8" rx=".9" fill="var(--md-sys-color-on-tertiary)" opacity=".3"/>' +
        '</g>' +
        '<g class="zp-item zp-item-1">' +
          '<rect x="10" y="17.6" width="8.6" height="10.4" rx="2" fill="var(--md-sys-color-surface-container-lowest)"/>' +
          '<rect x="12.2" y="20.6" width="4.2" height="1.6" rx=".8" fill="var(--md-sys-color-tertiary)"/>' +
          '<rect x="12.2" y="23.2" width="2.8" height="1.4" rx=".7" fill="var(--md-sys-color-tertiary)" opacity=".55"/>' +
        '</g>' +
        '<g class="zp-item zp-item-2">' +
          '<rect x="11" y="20.6" width="7.6" height="8.4" rx="1.8" fill="var(--md-sys-color-surface-container-lowest)"/>' +
          '<rect x="13" y="23.4" width="3.6" height="1.4" rx=".7" fill="var(--md-sys-color-tertiary)"/>' +
        '</g>' +
        '<g class="zp-box">' +
          '<rect x="27.4" y="17.6" width="14.6" height="20.4" rx="3.4" fill="var(--md-sys-color-primary)"/>' +
          '<rect x="27.4" y="17.6" width="14.6" height="4.8" rx="2.6" fill="var(--md-sys-color-primary)"/>' +
          '<rect x="29.6" y="19" width="10.2" height="1.4" rx=".7" fill="var(--md-sys-color-on-primary)" opacity=".24"/>' +
          '<g fill="var(--md-sys-color-on-primary)" opacity=".72">' +
            '<rect class="zp-tooth zp-tooth-1" x="34.9" y="24.8" width="1.6" height="2.4" rx=".8"/>' +
            '<rect class="zp-tooth zp-tooth-2" x="34.9" y="28.4" width="1.6" height="2.4" rx=".8"/>' +
            '<rect class="zp-tooth zp-tooth-3" x="34.9" y="32" width="1.6" height="2.4" rx=".8"/>' +
          '</g>' +
          '<rect class="zp-pull" x="34" y="18.6" width="3.4" height="4.4" rx="1.7" fill="var(--md-sys-color-tertiary-container)"/>' +
        '</g>' +
        '<g class="zp-spark" fill="var(--md-sys-color-primary)">' +
          '<circle cx="42.4" cy="10.4" r="1.5"/>' +
        '</g>' +
      '</svg>',

    export:
      '<svg class="scene sc-export" viewBox="0 0 48 48" aria-hidden="true" focusable="false">' +
        '<g class="ex-doc">' +
          '<rect x="12.4" y="5.6" width="19" height="24.6" rx="3" fill="var(--md-sys-color-surface-container-lowest)" stroke="var(--md-sys-color-primary)" stroke-width="1.5"/>' +
          '<rect x="16.4" y="10.4" width="9.6" height="2.6" rx="1.3" fill="var(--md-sys-color-primary)"/>' +
          '<rect x="16.4" y="15.6" width="11" height="1.8" rx=".9" fill="var(--md-sys-color-primary)" opacity=".5"/>' +
          '<rect x="16.4" y="19.4" width="8" height="1.8" rx=".9" fill="var(--md-sys-color-primary)" opacity=".5"/>' +
          '<rect x="16.4" y="23.2" width="9.6" height="1.8" rx=".9" fill="var(--md-sys-color-primary)" opacity=".5"/>' +
        '</g>' +
        '<g class="ex-arrow" fill="none" stroke="var(--md-sys-color-primary)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
          '<path d="M37.4 12 v13.6"/>' +
          '<path d="M33.8 22 l3.6 3.8 l3.6 -3.8"/>' +
        '</g>' +
        '<g class="ex-tray">' +
          '<path d="M10.6 31.6 h26.8 v5.8 a3.2 3.2 0 0 1 -3.2 3.2 H13.8 a3.2 3.2 0 0 1 -3.2 -3.2 z" fill="var(--md-sys-color-primary)"/>' +
          '<rect x="12.2" y="31.6" width="23.6" height="2.2" rx="1.1" fill="var(--md-sys-color-on-primary)" opacity=".26"/>' +
          '<path d="M20.2 36.2 l3.8 3.2 l3.8 -3.2" fill="none" stroke="var(--md-sys-color-on-primary)" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>' +
        '</g>' +
        '<g class="ex-spark" fill="var(--md-sys-color-primary)">' +
          '<circle cx="40.4" cy="6.6" r="1.5"/>' +
        '</g>' +
      '</svg>',

    save:
      '<svg class="scene sc-save" viewBox="0 0 48 48" aria-hidden="true" focusable="false">' +
        '<rect x="7.4" y="18.4" width="33.2" height="14" rx="7" fill="var(--md-sys-color-primary-container)" stroke="var(--md-sys-color-primary)" stroke-width="1.3"/>' +
        '<circle class="sv-knob" cx="15.2" cy="25.4" r="5" fill="var(--md-sys-color-primary)"/>' +
        '<g class="sv-check">' +
          '<circle cx="37.6" cy="13" r="6.4" fill="var(--md-sys-color-primary)"/>' +
          '<path d="M34.7 13.2 l2 2 l3.7 -4" fill="none" stroke="var(--md-sys-color-on-primary)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>' +
        '</g>' +
        '<g class="sv-spark" fill="var(--md-sys-color-primary)">' +
          '<circle cx="44" cy="33" r="1.5"/>' +
        '</g>' +
      '</svg>',

    nav:
      '<svg class="scene sc-nav" viewBox="0 0 48 48" aria-hidden="true" focusable="false">' +
        '<g class="nv-folder">' +
          '<path d="M6 16.4 a3 3 0 0 1 3 -3 h6.2 l3 3.4 h13.4 a3 3 0 0 1 3 3 v13.8 a3 3 0 0 1 -3 3 H9 a3 3 0 0 1 -3 -3 z" fill="var(--md-sys-color-primary)" opacity=".88"/>' +
          '<rect x="9.4" y="18.8" width="13.6" height="1.8" rx=".9" fill="var(--md-sys-color-on-primary)" opacity=".3"/>' +
        '</g>' +
        '<g class="nv-chev nv-chev-1"><path d="M36.2 19.4 l4.4 4.6 l-4.4 4.6" fill="none" stroke="var(--md-sys-color-primary)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></g>' +
        '<g class="nv-chev nv-chev-2"><path d="M40.4 19.4 l4.4 4.6 l-4.4 4.6" fill="none" stroke="var(--md-sys-color-primary)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" opacity=".42"/></g>' +
      '</svg>'
  };

  var ERROR_STAGE = '<span class="icon" data-icon="error"></span>';

  var scenes = [
    {
      id: 'extract',
      name: '解压 / 打开压缩包',
      short: '解压',
      trigger: '点击目录里的压缩包，或进入压缩包内目录 / 内层压缩包',
      motion: '盒子拉链亮起，一张文档从盒口向上抽出来；抽出后淡出，循环。',
      mock: 'dir',
      title: '正在解压…',
      detail: '资料.zip · 正在取出里面的内容',
      progress: 'none',
      cancel: false,
      loopMs: 1900,
      frames: [120, 560, 980, 1380],
      svg: svgs.extract,
    },
    {
      id: 'format',
      name: '格式化',
      short: '格式化',
      trigger: '源码页点击「格式化」（等待超过 180ms 才显示）',
      motion: '错位的代码条依次对齐到缩进参考线，末尾弹出对勾；表示“只整理排版”。',
      mock: 'source',
      title: '正在格式化…',
      detail: 'app.ts · Prettier · 只调整排版，不改内容',
      progress: 'none',
      cancel: false,
      loopMs: 1700,
      frames: [120, 470, 800, 1250],
      svg: svgs.format,
    },
    {
      id: 'search',
      name: '搜索',
      short: '搜索',
      trigger: '提交顶栏 / 搜索页的表单（“继续搜索”仍用行内按钮）',
      motion: '放大镜在文字行上扫过，经过的地方浮出命中高亮，末尾闪两粒匹配点。',
      mock: 'search',
      title: '正在搜索…',
      detail: '「部署」· 在全部文件中查找',
      progress: 'none',
      cancel: false,
      loopMs: 1700,
      frames: [140, 470, 800, 1150],
      svg: svgs.search,
    },
    {
      id: 'preview',
      name: '预览导航',
      short: '预览',
      trigger: '点击文档、源码或媒体链接（延迟 180ms 防闪）',
      motion: '一叠纸被“掀起来”：前页抬起、微微倾斜并露出一角，表示预览正在打开。',
      mock: 'doc',
      title: '正在加载…',
      detail: '正在打开预览：发布说明.md',
      progress: 'none',
      cancel: false,
      loopMs: 1900,
      frames: [120, 500, 900, 1300],
      svg: svgs.preview,
    },
    {
      id: 'zip',
      name: '文件夹 zip',
      short: '文件夹 zip',
      trigger: '目录页点击文件夹行的「打包下载」',
      motion: '文件从文件夹里依次飞进 zip 盒，拉链头向下拉合；对应可取消的等待。',
      mock: 'dir',
      title: '正在压缩文件夹…',
      detail: '资料集 · 24 项 → 资料集.zip',
      progress: 'indeterminate',
      cancel: true,
      loopMs: 1900,
      frames: [160, 560, 1000, 1500],
      svg: svgs.zip,
    },
    {
      id: 'export',
      name: '导出',
      short: '导出',
      trigger: '导出单文件 HTML / 离线包 / PNG（底部 dock，不挡正文）',
      motion: '文档向下滑进托盘，箭头向下，表示“写进文件”；进度条同时走真实百分比。',
      mock: 'doc',
      title: '正在导出单文件 HTML… 68%',
      detail: '收集链接文档 · 已内嵌 2 / 3 篇',
      progress: { value: 0.68, label: '导出进度' },
      cancel: false,
      dock: 'bottom',
      loopMs: 1600,
      frames: [100, 450, 800, 1150],
      svg: svgs.export,
    },
    {
      id: 'save',
      name: '保存设置',
      short: '保存',
      trigger: '设置页提交「保存 / 保存并重启」',
      motion: '开关滑到打开位，右上角弹出对勾；表示配置正在写入 Profile。',
      mock: 'settings',
      title: '正在保存…',
      detail: '写入 Profile · 重启后生效',
      progress: 'none',
      cancel: false,
      loopMs: 1400,
      frames: [80, 420, 760, 1100],
      svg: svgs.save,
    },
    {
      id: 'nav',
      name: '目录导航（兜底）',
      short: '目录导航',
      trigger: '点击普通目录链接（没有专属场景时；不强加新文案）',
      motion: '文件夹 + 两枚向右的路径箭头依次亮起；克制、不抢眼。',
      mock: 'dir',
      title: '正在加载…',
      detail: '正在进入：资料库 / 项目 /',
      progress: 'none',
      cancel: false,
      loopMs: 1300,
      frames: [80, 380, 700, 1000],
      svg: svgs.nav,
    }
  ];

  window.PROTO_LOADING = {
    scenes: scenes,
    byId: function (id) {
      for (var i = 0; i < scenes.length; i += 1) if (scenes[i].id === id) return scenes[i];
      return scenes[0];
    },
    errorStage: ERROR_STAGE,
    error: {
      id: 'error',
      name: '错误态（以文件夹 zip 为例）',
      short: '错误',
      trigger: '压缩超时 / 准备失败时复用同一张卡片，只把场景换成静态错误图标',
      motion: '不再循环；错误色只用在图标与文案上，背景与布局保持不变，避免闪跳。',
      mock: 'dir',
      title: '压缩超时，请重试',
      detail: '资料集没有打包完成，可以关闭后重试',
      progress: 'none',
      cancel: true,
      cancelLabel: '关闭',
      tone: 'error',
      error: true,
      loopMs: 0,
      frames: [],
    }
  };
})();
