//! Built-in plugin declarations and their typed contribution ports.
//!
//! Each plugin module owns its descriptor and the ports it registers through
//! `Context`; concrete renderers/helpers live in their feature or core modules
//! and are selected by the host's typed ports rather than plugin ids.

mod archive;
mod core;
mod export;
pub(crate) mod format;
mod highlight;
pub(crate) mod html;
mod markdown;
pub(crate) mod media;
mod search;
mod source;

use crate::plugin::{
    ActionKind, AssetKind, Effect, IslandKind, Plugin, PluginDescriptor, PluginKind, PreviewKind,
    ServiceKind,
};

pub(crate) enum Contribution {
    Preview(PreviewKind, u16),
    Action(ActionKind),
    Island(IslandKind),
    Asset(AssetKind),
    Service(ServiceKind),
}

pub(crate) struct BuiltinPlugin {
    descriptor: PluginDescriptor,
    contributions: Vec<Contribution>,
}

impl BuiltinPlugin {
    pub(crate) fn new(descriptor: PluginDescriptor, contributions: Vec<Contribution>) -> Self {
        Self {
            descriptor,
            contributions,
        }
    }
}

impl Plugin for BuiltinPlugin {
    fn descriptor(&self) -> PluginDescriptor {
        self.descriptor.clone()
    }

    fn activate(&self, ctx: &mut crate::plugin::Context) -> Result<Effect, String> {
        for capability in &self.descriptor.provides {
            ctx.register_capability(capability);
        }
        let plugin_id = &self.descriptor.id;
        let mut effect = Effect::empty();
        for contribution in &self.contributions {
            effect.extend(match contribution {
                Contribution::Preview(kind, priority) => {
                    ctx.register_preview(plugin_id, *kind, *priority)
                }
                Contribution::Action(action) => ctx.register_action(plugin_id, *action),
                Contribution::Island(island) => ctx.register_island(plugin_id, *island),
                Contribution::Asset(asset) => ctx.register_asset(plugin_id, *asset),
                Contribution::Service(service) => ctx.register_service(plugin_id, *service),
            });
        }
        Ok(effect)
    }
}

pub(crate) fn descriptor(
    id: &str,
    name: &str,
    kind: PluginKind,
    requires: &[&str],
    provides: &[&str],
    description: &str,
) -> PluginDescriptor {
    PluginDescriptor {
        id: id.to_string(),
        name: name.to_string(),
        kind,
        requires: requires.iter().map(|value| value.to_string()).collect(),
        provides: provides.iter().map(|value| value.to_string()).collect(),
        description: description.to_string(),
    }
}

pub(crate) fn builtin_plugin(
    descriptor: PluginDescriptor,
    contributions: Vec<Contribution>,
) -> Box<dyn Plugin> {
    Box::new(BuiltinPlugin::new(descriptor, contributions))
}

pub(crate) fn builtin_plugins() -> Vec<Box<dyn Plugin>> {
    let mut plugins = core::plugins();
    plugins.push(markdown::plugin());
    plugins.push(source::plugin());
    plugins.push(highlight::plugin());
    plugins.push(search::plugin());
    plugins.push(media::plugin());
    plugins.push(archive::plugin());
    plugins.push(html::plugin());
    plugins.push(export::plugin());
    plugins.extend(format::plugins());
    plugins
}
