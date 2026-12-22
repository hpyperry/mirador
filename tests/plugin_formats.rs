//! Format-provider coverage for #206: XSD uses the built-in XML Prettier
//! provider, while Shell/DTD/BAT/CMD deliberately have no built-in formatter.

use std::path::Path;

use mirador::plugin::PluginHost;

#[test]
fn xsd_uses_builtin_xml_prettier_provider() {
    let host = PluginHost::builtins();
    let provider = host
        .format_provider_for(Path::new("schema.xsd"))
        .expect("xsd provider");
    assert_eq!(provider.plugin_id, "format-prettier");
    assert_eq!(provider.engine.prettier_parser(), Some("xml"));
    assert_eq!(provider.engine.prettier_worker(), Some("core"));
    // DTD is highlighted as XML but the XML parser must not claim it.
    assert!(host.format_provider_for(Path::new("legacy.dtd")).is_none());
    for name in [
        "script.bat",
        "helper.cmd",
        "deploy.sh",
        "prompt.zsh",
        "fish.fish",
    ] {
        assert!(
            host.format_provider_for(Path::new(name)).is_none(),
            "{name}"
        );
    }
}

#[test]
fn prettier_plugin_description_names_xsd_and_formatter_limits() {
    let host = PluginHost::builtins();
    let prettier = host
        .records
        .iter()
        .find(|record| record.descriptor.id == "format-prettier")
        .expect("format-prettier plugin record");
    let description = &prettier.descriptor.description;
    assert!(description.contains("XML/XSD"), "{description}");
    assert!(description.contains("无内置格式化器"), "{description}");
    assert!(description.contains("shfmt"), "{description}");
}
