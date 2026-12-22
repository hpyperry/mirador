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
            description: "处理 JSON/JSON5/JSONC、JavaScript/JSX、TypeScript/TSX、CSS/SCSS/Less、HTML、Vue、Svelte、Markdown/MDX、YAML/YML、GraphQL/GQL、XML/XSD、INI/CFG/CONF（含 .editorconfig）、.properties/.env；不含 Shell/DTD/BAT/CMD（Shell 需本机 shfmt，DTD/BAT/CMD 无内置格式化器）",
            worker: "core",
            specs: core::SPECS,
        }),
        Box::new(PrettierPlugin {
            id: "format-prettier-java",
            name: "Prettier Java 格式化",
            description: "处理 Java 源码（.java）；内置 prettier-plugin-java 2.12.0 + tree-sitter WASM",
            worker: "java",
            specs: java::SPECS,
        }),
    ]
}

mod core;
mod java;
