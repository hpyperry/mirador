use crate::plugin::{
    Context, Effect, FormatEngine, FormatProvider, Plugin, PluginDescriptor, PluginKind,
};

pub(crate) struct PrettierSpec {
    pub extensions: &'static [&'static str],
    pub file_names: &'static [&'static str],
    pub parser: &'static str,
}

struct PrettierPlugin {
    id: &'static str,
    name: &'static str,
    description: &'static str,
    worker: &'static str,
    specs: &'static [PrettierSpec],
}

impl Plugin for PrettierPlugin {
    fn descriptor(&self) -> PluginDescriptor {
        crate::plugin::descriptor(
            self.id,
            self.name,
            PluginKind::Builtin,
            &["core.fs", "assets"],
            &["format"],
            self.description,
        )
    }

    fn activate(&self, ctx: &mut Context) -> Result<Effect, String> {
        let mut combined = Effect::empty();
        for spec in self.specs {
            let provider = FormatProvider {
                id: format!("prettier-{}", spec.parser),
                plugin_id: self.id.to_string(),
                label: format!("Prettier ({})", spec.parser),
                extensions: spec
                    .extensions
                    .iter()
                    .map(|value| value.to_string())
                    .collect(),
                file_names: spec
                    .file_names
                    .iter()
                    .map(|value| value.to_string())
                    .collect(),
                engine: FormatEngine::Prettier {
                    parser: spec.parser.to_string(),
                    worker: self.worker,
                },
                priority: 200,
            };
            combined.extend(ctx.register_format_provider(provider));
        }
        Ok(combined)
    }
}

pub(crate) fn plugins() -> Vec<Box<dyn Plugin>> {
    vec![
        Box::new(PrettierPlugin {
            id: "format-prettier",
            name: "Prettier 格式化",
            description: "支持 JSON、JavaScript/TypeScript、CSS、HTML、Markdown、YAML 等常见格式；不含 Shell、DTD、BAT、CMD。",
            worker: "core",
            specs: core::SPECS,
        }),
        Box::new(PrettierPlugin {
            id: "format-prettier-java",
            name: "Prettier Java 格式化",
            description: "支持 Java 源码（.java）。",
            worker: "java",
            specs: java::SPECS,
        }),
    ]
}

mod core;
mod java;
