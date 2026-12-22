use super::PrettierSpec;

/// Prettier providers bundled with the binary. `json` uses Prettier's official
/// `json-stringify` printer in the worker (mapped by parser id).
pub(super) const SPECS: &[PrettierSpec] = &[
    PrettierSpec {
        extensions: &["json"],
        file_names: &[],
        parser: "json",
    },
    PrettierSpec {
        extensions: &["json5"],
        file_names: &[],
        parser: "json5",
    },
    PrettierSpec {
        extensions: &["jsonc"],
        file_names: &[],
        parser: "jsonc",
    },
    PrettierSpec {
        extensions: &["js", "mjs", "cjs", "jsx"],
        file_names: &[],
        parser: "babel",
    },
    PrettierSpec {
        extensions: &["ts", "tsx"],
        file_names: &[],
        parser: "typescript",
    },
    PrettierSpec {
        extensions: &["css"],
        file_names: &[],
        parser: "css",
    },
    PrettierSpec {
        extensions: &["scss"],
        file_names: &[],
        parser: "scss",
    },
    PrettierSpec {
        extensions: &["less"],
        file_names: &[],
        parser: "less",
    },
    PrettierSpec {
        extensions: &["html", "htm", "xhtml", "xht"],
        file_names: &[],
        parser: "html",
    },
    PrettierSpec {
        extensions: &["vue"],
        file_names: &[],
        parser: "vue",
    },
    PrettierSpec {
        extensions: &["svelte"],
        file_names: &[],
        parser: "svelte",
    },
    PrettierSpec {
        extensions: &["md", "markdown"],
        file_names: &[],
        parser: "markdown",
    },
    PrettierSpec {
        extensions: &["mdx"],
        file_names: &[],
        parser: "mdx",
    },
    PrettierSpec {
        extensions: &["yaml", "yml"],
        file_names: &[],
        parser: "yaml",
    },
    PrettierSpec {
        extensions: &["graphql", "gql"],
        file_names: &[],
        parser: "graphql",
    },
    PrettierSpec {
        extensions: &["xml", "xsd"],
        file_names: &[],
        parser: "xml",
    },
    PrettierSpec {
        extensions: &["ini", "cfg", "conf"],
        file_names: &[".editorconfig"],
        parser: "ini",
    },
    PrettierSpec {
        extensions: &["properties", "env"],
        file_names: &[".env", ".env.local"],
        parser: "dot-properties",
    },
];
