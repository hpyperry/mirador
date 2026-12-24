use super::*;

pub(super) struct SaveFormData {
    pub(super) form: HashMap<String, String>,
    pub(super) cert_upload: Option<Vec<u8>>,
    pub(super) key_upload: Option<Vec<u8>>,
    pub(super) formatter_uploads: BTreeMap<String, Vec<u8>>,
}

/// Read the save request body, mapping malformed or oversized parts to the
/// early error response.
pub(super) async fn read_save_form(
    state: &AppState,
    wants_json: bool,
    mut multipart: Multipart,
) -> Result<SaveFormData, Response> {
    let mut form: HashMap<String, String> = HashMap::new();
    let mut cert_upload: Option<Vec<u8>> = None;
    let mut key_upload: Option<Vec<u8>> = None;
    let mut formatter_uploads: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    loop {
        let field = match multipart.next_field().await {
            Ok(Some(field)) => field,
            Ok(None) => break,
            Err(_) => {
                return Err(settings_save_early_error(
                    state,
                    wants_json,
                    StatusCode::BAD_REQUEST,
                    "表单格式不正确",
                )
                .await);
            }
        };
        let Some(name) = field.name().map(str::to_string) else {
            continue;
        };
        if name == "tls_cert_file" || name == "tls_key_file" {
            let filename = field.file_name().map(str::to_string);
            let bytes = match field.bytes().await {
                Ok(bytes) => bytes,
                Err(_) => {
                    return Err(settings_save_early_error(
                        state,
                        wants_json,
                        StatusCode::BAD_REQUEST,
                        "无法读取上传文件",
                    )
                    .await);
                }
            };
            if filename.as_deref().is_some_and(|value| !value.is_empty()) && !bytes.is_empty() {
                if bytes.len() > 1024 * 1024 {
                    return Err(settings_save_early_error(
                        state,
                        wants_json,
                        StatusCode::PAYLOAD_TOO_LARGE,
                        "TLS 文件不能超过 1 MB",
                    )
                    .await);
                }
                if name == "tls_cert_file" {
                    cert_upload = Some(bytes.to_vec());
                } else {
                    key_upload = Some(bytes.to_vec());
                }
            }
        } else if let Some(command) = name.strip_prefix("formatter_file_") {
            if command.is_empty() || !crate::plugin::is_supported_system_tool(command) {
                return Err(settings_save_early_error(
                    state,
                    wants_json,
                    StatusCode::BAD_REQUEST,
                    "不支持的格式化工具上传",
                )
                .await);
            }
            let filename = field.file_name().map(str::to_string);
            let bytes = match field.bytes().await {
                Ok(bytes) => bytes,
                Err(_) => {
                    return Err(settings_save_early_error(
                        state,
                        wants_json,
                        StatusCode::BAD_REQUEST,
                        "无法读取上传文件",
                    )
                    .await);
                }
            };
            if filename.as_deref().is_some_and(|value| !value.is_empty()) && !bytes.is_empty() {
                let upload_limit = state.limits.format.max_upload_bytes;
                if bytes.len() as u64 > upload_limit {
                    let message = format!(
                        "可执行文件超过上传上限（{}）",
                        crate::limits::size_label(upload_limit)
                    );
                    return Err(settings_save_early_error(
                        state,
                        wants_json,
                        StatusCode::PAYLOAD_TOO_LARGE,
                        &message,
                    )
                    .await);
                }
                formatter_uploads.insert(command.to_string(), bytes.to_vec());
            }
        } else {
            match field.text().await {
                Ok(text) => {
                    form.insert(name, text);
                }
                Err(_) => {
                    return Err(settings_save_early_error(
                        state,
                        wants_json,
                        StatusCode::BAD_REQUEST,
                        "表单格式不正确",
                    )
                    .await);
                }
            }
        }
    }
    Ok(SaveFormData {
        form,
        cert_upload,
        key_upload,
        formatter_uploads,
    })
}
