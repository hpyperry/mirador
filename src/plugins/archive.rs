use super::{Contribution, builtin_plugin, descriptor};
use crate::plugin::{Plugin, PluginKind, PreviewKind};

pub(super) fn plugin() -> Box<dyn Plugin> {
    builtin_plugin(
        descriptor(
            "ext-archive",
            "压缩包预览",
            PluginKind::Builtin,
            &["core.fs"],
            &["ext.archive"],
            "ZIP/tar/7z 虚拟路径、解压缓存、安全上限与编码回退",
        ),
        vec![Contribution::Preview(PreviewKind::Archive, 900)],
    )
}
