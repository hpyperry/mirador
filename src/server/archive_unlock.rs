//! Password prompt, in-memory unlock sessions and the
//! `/_archive?__mirador=archive` unlock endpoint for encrypted archives.
//!
//! Password handling rules:
//! - the password only travels in a POST body (JSON fetch or native form);
//!   the URL, access log, profile and rendered HTML never contain it;
//! - it is kept in `ArchiveUnlocks` (process memory, zeroized when the session
//!   ends) and as a SHA-256 fingerprint in the extraction cache key;
//! - a fresh entry or a refresh asks again from the outermost layer; links
//!   inside the archive and the request right after an unlock reuse the
//!   cookie session, and subresources (images/styles) ride on it too;
//! - nested encrypted layers each get their own password round.

use super::browse::{load_archive, walk_archive};
use super::*;
use zeroize::Zeroizing;

pub(super) const ARCHIVE_COOKIE: &str = "mirador_archive_unlock";
const UNLOCK_ENDPOINT: &str = "/_archive?__mirador=archive";
const MAX_UNLOCK_BODY_BYTES: usize = 64 * 1024;
const MAX_PASSWORD_BYTES: usize = 1024;
const MAX_TARGET_BYTES: usize = 8192;
const MAX_QUERY_BYTES: usize = 4096;

/// One encrypted layer that still needs a password.
#[derive(Clone)]
pub(super) struct ArchivePrompt {
    /// Virtual path of the encrypted layer (`outer.zip/inner.zip`).
    pub archive_rel: String,
    /// File name shown to the reader (`inner.zip`).
    pub label: String,
    /// Where "取消" goes: the parent virtual/real directory.
    pub cancel_href: String,
}

impl ArchivePrompt {
    fn new(archive_rel: &str, outer_archive_rel: &str) -> Self {
        let label = archive_rel
            .rsplit('/')
            .next()
            .unwrap_or(archive_rel)
            .to_string();
        let cancel_href = if archive_rel == outer_archive_rel {
            match outer_archive_rel.rsplit_once('/') {
                Some((parent, _)) if !parent.is_empty() => {
                    format!("/{}/", encode_path(parent))
                }
                _ => "/".to_string(),
            }
        } else {
            format!("/{}/", encode_path(outer_archive_rel.trim_end_matches('/')))
        };
        Self {
            archive_rel: archive_rel.to_string(),
            label,
            cancel_href,
        }
    }
}

enum CookieAction {
    None,
    Set(String),
    Clear,
}

/// Per-request view of the browser's unlock session. Created from the cookie
/// in `handle_archive` (or by the unlock endpoint) and dropped at the end of
/// the request; the cookie is written back through `apply_cookie`.
pub(super) struct ArchiveAccess {
    unlocks: archive::ArchiveUnlocks,
    secure: bool,
    session_id: Option<String>,
    session: Option<Arc<archive::UnlockSession>>,
    candidate: Option<Zeroizing<String>>,
    candidate_used: bool,
    denied_grants: bool,
    /// Set when a layer still needs a password (or the supplied one failed).
    pub pending: Option<ArchivePrompt>,
    /// Set when the candidate password was rejected by the current layer.
    pub bad_password: Option<archive::ArchiveError>,
    /// Last extraction error, for the JSON unlock endpoint.
    pub last_error: Option<archive::ArchiveError>,
    cookie_action: CookieAction,
    target_rel: String,
    raw_query: String,
    outer_archive_rel: String,
}

impl ArchiveAccess {
    pub(super) fn from_request(
        state: &AppState,
        headers: &HeaderMap,
        raw_path: &str,
        query: Option<&str>,
    ) -> Self {
        let cookie_id = session_cookie(headers);
        let session = cookie_id
            .as_deref()
            .and_then(|id| state.archive_unlocks.open(id));
        let session_id = session
            .as_ref()
            .map(|_| cookie_id.clone().unwrap_or_default());
        let target_rel = percent_decode_str(raw_path)
            .decode_utf8()
            .map(|value| value.trim_start_matches('/').to_string())
            .unwrap_or_else(|_| raw_path.trim_start_matches('/').to_string());
        Self {
            unlocks: state.archive_unlocks.clone(),
            secure: state.tls,
            session_id,
            session,
            candidate: None,
            candidate_used: false,
            denied_grants: false,
            pending: None,
            bad_password: None,
            last_error: None,
            cookie_action: CookieAction::None,
            target_rel,
            raw_query: query.unwrap_or("").to_string(),
            outer_archive_rel: String::new(),
        }
    }

    pub(super) fn with_candidate(mut self, password: Zeroizing<String>) -> Self {
        self.candidate = Some(password);
        self
    }

    pub(super) fn set_outer_archive(&mut self, archive_rel: &str) {
        self.outer_archive_rel = archive_rel.to_string();
    }

    pub(super) fn outer_archive_rel(&self) -> &str {
        &self.outer_archive_rel
    }

    pub(super) fn target_rel(&self) -> &str {
        &self.target_rel
    }

    pub(super) fn raw_query(&self) -> &str {
        &self.raw_query
    }

    /// Prompt for the layer named by `request`, with a cancel target derived
    /// from where the layer sits in the nesting chain.
    pub(super) fn prompt_for(&self, request: &ArchiveRequest) -> ArchivePrompt {
        let outer = if self.outer_archive_rel.is_empty() {
            request.archive_rel.as_str()
        } else {
            self.outer_archive_rel.as_str()
        };
        ArchivePrompt::new(&request.archive_rel, outer)
    }

    pub(super) fn has_grants(&self) -> bool {
        self.session.as_ref().is_some_and(|s| s.has_grants())
    }

    /// Password for one archive layer when this session unlocked it. Denied
    /// grants (fresh entry/refresh) never expose the session's passwords.
    pub(super) fn password_for(&self, archive: &Path) -> Option<Zeroizing<String>> {
        if self.denied_grants {
            return None;
        }
        self.session.as_ref()?.password_for(archive)
    }

    /// The one candidate password from an unlock POST; consumed at most once.
    pub(super) fn take_candidate(&mut self) -> Option<Zeroizing<String>> {
        if self.candidate_used {
            return None;
        }
        self.candidate_used = true;
        self.candidate.take()
    }

    /// Remember a verified password and keep the session (creating the
    /// cookie on first grant).
    pub(super) fn grant(&mut self, archive: &Path, password: &str) {
        let created = self.session.is_none();
        let id = self
            .unlocks
            .grant(self.session_id.as_deref(), archive, password);
        if created || self.session_id.as_deref() != Some(id.as_str()) {
            self.cookie_action = CookieAction::Set(id.clone());
        }
        self.session_id = Some(id.clone());
        self.session = self.unlocks.open(&id);
    }

    pub(super) fn set_entry_pass(&self) {
        if let Some(session) = &self.session {
            session.set_entry_pass();
        }
    }

    fn take_entry_pass(&self) -> bool {
        self.session
            .as_ref()
            .is_some_and(|session| session.take_entry_pass())
    }

    pub(super) fn deny_grants(&mut self) {
        self.denied_grants = true;
    }

    pub(super) fn denied_grants(&self) -> bool {
        self.denied_grants
    }

    pub(super) fn revoke(&mut self) {
        if let Some(id) = self.session_id.take() {
            self.unlocks.revoke(&id);
            self.cookie_action = CookieAction::Clear;
        }
        self.session = None;
    }

    /// Attach the session cookie change (created, revoked, or unchanged).
    pub(super) fn apply_cookie(&mut self, response: &mut Response) {
        let secure = if self.secure { "; Secure" } else { "" };
        let value = match &self.cookie_action {
            CookieAction::None => return,
            CookieAction::Set(id) => {
                format!("{ARCHIVE_COOKIE}={id}; Path=/; HttpOnly; SameSite=Lax{secure}")
            }
            CookieAction::Clear => {
                format!("{ARCHIVE_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0{secure}")
            }
        };
        self.cookie_action = CookieAction::None;
        if let Ok(header_value) = axum::http::HeaderValue::from_str(&value) {
            response
                .headers_mut()
                .append(header::SET_COOKIE, header_value);
        }
    }
}

/// The cookie holding the opaque unlock-session id (never the password).
pub(super) fn session_cookie(headers: &HeaderMap) -> Option<String> {
    let cookie = headers.get(header::COOKIE)?.to_str().ok()?;
    for part in cookie.split(';') {
        let Some((name, value)) = part.trim().split_once('=') else {
            continue;
        };
        if name == ARCHIVE_COOKIE
            && !value.is_empty()
            && value.len() <= 128
            && value.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            return Some(value.to_string());
        }
    }
    None
}

/// A document navigation (as opposed to an image/style/fetch subresource).
/// Missing `Sec-Fetch-Dest` is treated as a page entry so non-browser clients
/// cannot skip the password prompt.
pub(super) fn is_document_request(headers: &HeaderMap) -> bool {
    match headers
        .get("sec-fetch-dest")
        .and_then(|value| value.to_str().ok())
    {
        Some(dest) => matches!(dest, "document" | "iframe" | "frame"),
        None => true,
    }
}

/// Chrome/Firefox mark reloads (F5, `location.reload()`) and the redirect that
/// follows a native form POST with `Cache-Control: max-age=0`; hard reloads
/// add `no-cache`/`Pragma`. The one-shot entry pass set by a successful unlock
/// lets the post-unlock request through before this check applies.
pub(super) fn is_reload(headers: &HeaderMap) -> bool {
    let cache_control = headers
        .get(header::CACHE_CONTROL)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let pragma = headers
        .get(header::PRAGMA)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    cache_control
        .split(',')
        .any(|directive| matches!(directive.trim(), "max-age=0" | "no-cache"))
        || pragma
            .split(',')
            .any(|directive| directive.trim() == "no-cache")
}

/// True when the Referer is a page inside the same archive tree. Used only to
/// decide whether an existing cookie session may be reused on an in-archive
/// link click (the cookie itself is the security boundary; a missing Referer
/// just asks again).
pub(super) fn referer_inside_archive(headers: &HeaderMap, archive_rel: &str) -> bool {
    let archive_rel = archive_rel.trim_matches('/');
    if archive_rel.is_empty() {
        return false;
    }
    let Some(referer) = headers
        .get(header::REFERER)
        .and_then(|value| value.to_str().ok())
    else {
        return false;
    };
    let Some(path) = referer_path(headers, referer) else {
        return false;
    };
    path == archive_rel || path.starts_with(&format!("{archive_rel}/"))
}

fn referer_path(headers: &HeaderMap, referer: &str) -> Option<String> {
    let without_fragment = referer.split('#').next().unwrap_or(referer);
    let without_query = without_fragment
        .split('?')
        .next()
        .unwrap_or(without_fragment);
    let path = if let Some(rest) = without_query
        .strip_prefix("http://")
        .or_else(|| without_query.strip_prefix("https://"))
    {
        let slash = rest.find('/')?;
        // Only same-origin pages count as "inside the archive": an external
        // page whose path happens to be `/a.zip/` must not reuse the session.
        let authority = &rest[..slash];
        let host = headers
            .get(header::HOST)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("")
            .trim();
        if host.is_empty() || !authority.eq_ignore_ascii_case(host) {
            return None;
        }
        &rest[slash..]
    } else if without_query.starts_with('/') {
        without_query
    } else {
        return None;
    };
    let decoded = percent_decode_str(path).decode_utf8().ok()?;
    Some(
        decoded
            .trim_start_matches('/')
            .trim_end_matches('/')
            .to_string(),
    )
}

/// Entry gate for archive document requests: reuse the session only for
/// in-archive link navigation (or the one request after an unlock); a refresh,
/// a new tab/typed URL or an external link drops the grants so the outermost
/// encrypted layer is asked again.
pub(super) fn apply_entry_gate(access: &mut ArchiveAccess, headers: &HeaderMap, mode: ServeMode) {
    if !access.has_grants() || !is_document_request(headers) {
        return;
    }
    if access.take_entry_pass() {
        return;
    }
    if mode == ServeMode::Preview
        && !is_reload(headers)
        && referer_inside_archive(headers, access.outer_archive_rel())
    {
        return;
    }
    access.deny_grants();
}

/// Response for a document that needs a password: the same page shell with a
/// `<dialog open>` password prompt (upgraded to a modal by the archive island;
/// the plain form POST still works without JS). No archive entries are read or
/// rendered before a password verifies.
pub(super) async fn unlock_page(
    state: &AppState,
    access: &ArchiveAccess,
    error: Option<&str>,
    is_head: bool,
) -> Response {
    let Some(prompt) = access.pending.clone() else {
        return error_page(state, StatusCode::BAD_REQUEST, "压缩包无法预览", is_head).await;
    };
    let target = access.target_rel();
    let query = access.raw_query();
    let label = escape_html(&prompt.label);
    let target_attr = escape_html(target);
    let query_attr = escape_html(query);
    let cancel_attr = escape_html(&prompt.cancel_href);
    let (error_hidden, error_text) = match error {
        Some(message) => ("", escape_html(message)),
        None => (" hidden", String::new()),
    };
    let dialog = format!(
        "<dialog class=\"archive-lock-dialog\" id=\"archive-unlock-dialog\" aria-modal=\"true\" \
         aria-labelledby=\"archive-unlock-title\" open data-archive-unlock=\"1\" \
         data-archive-endpoint=\"{endpoint}\" data-archive-path=\"{target_attr}\" \
         data-archive-query=\"{query_attr}\" data-archive-cancel=\"{cancel_attr}\">\
         <form class=\"archive-lock-form\" id=\"archive-unlock-form\" method=\"post\" action=\"{endpoint}\">\
         <input type=\"hidden\" name=\"path\" value=\"{target_attr}\">\
         <input type=\"hidden\" name=\"query\" value=\"{query_attr}\">\
         <div class=\"archive-lock-head\"><span class=\"archive-lock-icon\">{lock}</span>\
         <div class=\"archive-lock-heading\"><h2 class=\"archive-lock-title\" id=\"archive-unlock-title\">压缩包已加密</h2>\
         <p class=\"archive-lock-desc\">请输入 <strong id=\"archive-unlock-layer\">{label}</strong> 的密码以继续预览。</p></div></div>\
         <label class=\"archive-lock-field\"><span>密码</span>\
         <input class=\"archive-lock-input\" id=\"archive-unlock-password\" name=\"password\" type=\"password\" \
         maxlength=\"512\" autocomplete=\"off\" autocapitalize=\"off\" spellcheck=\"false\" \
         aria-required=\"true\" aria-describedby=\"archive-unlock-error\" autofocus></label>\
         <p class=\"archive-lock-hint\">密码只用于本次解锁，不会保存；刷新或重新进入时会再次询问。</p>\
         <p class=\"archive-lock-error\" id=\"archive-unlock-error\" role=\"alert\"{error_hidden}>{error_text}</p>\
         <div class=\"archive-lock-actions\"><a class=\"action\" id=\"archive-unlock-cancel\" href=\"{cancel_attr}\" data-loading-scene=\"generic\">取消</a>\
         <button class=\"action primary\" id=\"archive-unlock-submit\" type=\"submit\">解锁预览</button></div>\
         </form></dialog>",
        endpoint = UNLOCK_ENDPOINT,
        lock = icon("lock"),
    );
    let body = format!("<div class=\"content-card archive-lock-page\">{dialog}</div>");
    let trimmed = target.trim_end_matches('/');
    let crumb_kind = if target.ends_with('/') {
        PageKind::Dir
    } else {
        PageKind::Doc
    };
    let crumbs = page_crumbs(state, trimmed, crumb_kind);
    let gap_crumb = gap_crumb_html(&crumbs);
    let title = trimmed.rsplit('/').next().unwrap_or("压缩包").to_string();
    html_page(
        state,
        StatusCode::OK,
        Page {
            title: "需要密码".to_string(),
            rel: trimmed.to_string(),
            query: String::new(),
            kind: PageKind::Other,
            body,
            topbar_title: Some(title),
            gap_crumb,
            island_head: None,
        },
        is_head,
    )
    .await
}

struct UnlockForm {
    path: String,
    query: String,
    password: Zeroizing<String>,
}

fn parse_unlock_form(body: &[u8]) -> Result<UnlockForm, &'static str> {
    let text = std::str::from_utf8(body).map_err(|_| "请求格式不正确")?;
    let mut path = None;
    let mut query = None;
    let mut password = None;
    for pair in text.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (raw_key, raw_value) = pair.split_once('=').unwrap_or((pair, ""));
        let key = decode_form_component(raw_key).ok_or("请求格式不正确")?;
        let value = decode_form_component(raw_value).ok_or("请求格式不正确")?;
        match key.as_str() {
            "path" => path = Some(value),
            "query" => query = Some(value),
            "password" => password = Some(Zeroizing::new(value)),
            _ => {}
        }
    }
    Ok(UnlockForm {
        path: path.unwrap_or_default(),
        query: query.unwrap_or_default(),
        password: password.unwrap_or_else(|| Zeroizing::new(String::new())),
    })
}

fn decode_form_component(raw: &str) -> Option<String> {
    let replaced = raw.replace('+', " ");
    percent_decode_str(&replaced)
        .decode_utf8()
        .ok()
        .map(|value| value.into_owned())
}

/// Normalize the target URL path carried in the POST body. It is the decoded
/// relative path (the hidden field rendered by the prompt, or `location` for
/// the island), never the password.
fn normalize_target(raw: &str) -> Result<String, &'static str> {
    if raw.is_empty()
        || raw.len() > MAX_TARGET_BYTES
        || raw.contains('\0')
        || raw.contains('\\')
        || raw.contains('\r')
        || raw.contains('\n')
    {
        return Err("压缩包路径不正确");
    }
    let trimmed = raw.trim_start_matches('/');
    if trimmed.is_empty() || trimmed.split('/').any(|part| part == ".." || part == ".") {
        return Err("压缩包路径不正确");
    }
    Ok(trimmed.to_string())
}

fn normalize_query(raw: &str) -> Result<String, &'static str> {
    let trimmed = raw.trim_start_matches('?');
    if trimmed.len() > MAX_QUERY_BYTES
        || !trimmed.is_ascii()
        || trimmed.bytes().any(|byte| byte < 0x20 || byte == 0x7f)
    {
        return Err("地址格式不正确");
    }
    Ok(trimmed.to_string())
}

fn target_location(rel: &str, query: &str) -> String {
    let path = format!("/{}", encode_path(rel));
    if query.is_empty() {
        path
    } else {
        format!("{path}?{query}")
    }
}

fn parse_query_map(raw: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for pair in raw.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        if let (Some(key), Some(value)) = (decode_form_component(key), decode_form_component(value))
        {
            map.insert(key, value);
        }
    }
    map
}

async fn unlock_form_error(
    state: &AppState,
    want_json: bool,
    status: StatusCode,
    message: &str,
) -> Response {
    if want_json {
        json_response(
            status,
            serde_json::json!({ "status": "error", "message": message }),
        )
    } else {
        error_page(state, status, message, false).await
    }
}

/// `POST /_archive?__mirador=archive` - verify a password for the next locked
/// layer of `path`. JSON (`Accept: application/json`) yields
/// `{status: ready|need|error}` for the modal island; a native form POST gets
/// a 303 back to the target on success and a re-rendered prompt on error.
/// Read and validate the unlock form. Every failure is already mapped to the
/// rendered JSON/HTML error response.
async fn read_unlock_form(
    state: &AppState,
    want_json: bool,
    body: axum::body::Body,
) -> Result<(UnlockForm, String, String), Response> {
    let bytes = match axum::body::to_bytes(body, MAX_UNLOCK_BODY_BYTES).await {
        Ok(bytes) => bytes,
        Err(_) => {
            return Err(unlock_form_error(
                state,
                want_json,
                StatusCode::PAYLOAD_TOO_LARGE,
                "请求体过大",
            )
            .await);
        }
    };
    let form = match parse_unlock_form(&bytes) {
        Ok(form) => form,
        Err(message) => {
            return Err(
                unlock_form_error(state, want_json, StatusCode::BAD_REQUEST, message).await,
            );
        }
    };
    let target_rel = match normalize_target(&form.path) {
        Ok(target) => target,
        Err(message) => {
            return Err(
                unlock_form_error(state, want_json, StatusCode::BAD_REQUEST, message).await,
            );
        }
    };
    let target_query = match normalize_query(&form.query) {
        Ok(query) => query,
        Err(message) => {
            return Err(
                unlock_form_error(state, want_json, StatusCode::BAD_REQUEST, message).await,
            );
        }
    };
    Ok((form, target_rel, target_query))
}

/// Validate the submitted password against the next locked layer and build the
/// JSON or HTML response, keeping the unlock cookie attached.
async fn unlock_response(
    state: &AppState,
    want_json: bool,
    headers: &HeaderMap,
    form: UnlockForm,
    target_rel: &str,
    target_query: &str,
    outer_request: ArchiveRequest,
) -> Response {
    let raw_path = format!("/{}", encode_path(target_rel));
    let query_map = parse_query_map(target_query);
    let mut access = ArchiveAccess::from_request(state, headers, &raw_path, Some(target_query));
    access.set_outer_archive(&outer_request.archive_rel);
    let prompt = access.prompt_for(&outer_request);
    if form.password.is_empty() || form.password.len() > MAX_PASSWORD_BYTES {
        let message = if form.password.is_empty() {
            "请输入密码"
        } else {
            "密码过长"
        };
        access.pending = Some(prompt.clone());
        let mut response = if want_json {
            json_response(
                StatusCode::BAD_REQUEST,
                serde_json::json!({ "status": "error", "message": message }),
            )
        } else {
            unlock_page(state, &access, Some(message), false).await
        };
        access.apply_cookie(&mut response);
        return response;
    }
    access = access.with_candidate(form.password);
    let attempt = unlock_attempt(state, &outer_request, &raw_path, &query_map, &mut access).await;
    let mut response = match attempt {
        Ok(()) => {
            access.set_entry_pass();
            if want_json {
                json_response(
                    StatusCode::OK,
                    serde_json::json!({
                        "status": "ready",
                        "redirect": target_location(target_rel, target_query),
                    }),
                )
            } else {
                see_other(&target_location(target_rel, target_query))
            }
        }
        Err(page) => unlock_attempt_error(state, want_json, &access, prompt, page).await,
    };
    access.apply_cookie(&mut response);
    response
}

/// Render the failed-attempt branch: bad password, next locked layer, or the
/// page/JSON error.
async fn unlock_attempt_error(
    state: &AppState,
    want_json: bool,
    access: &ArchiveAccess,
    prompt: ArchivePrompt,
    page: Response,
) -> Response {
    if let Some(error) = access.bad_password.clone() {
        let prompt = access.pending.clone().unwrap_or(prompt);
        let copy = error.copy();
        if want_json {
            json_response(
                StatusCode::UNAUTHORIZED,
                serde_json::json!({
                    "status": "error",
                    "title": copy.title,
                    "message": copy.message,
                    "advice": copy.advice,
                    "layer": prompt.label,
                    "archive": prompt.archive_rel,
                }),
            )
        } else {
            let message = format!("{} {}", copy.message, copy.advice);
            unlock_page(state, access, Some(&message), false).await
        }
    } else if let Some(prompt) = access.pending.clone() {
        if want_json {
            json_response(
                StatusCode::OK,
                serde_json::json!({
                    "status": "need",
                    "layer": prompt.label,
                    "archive": prompt.archive_rel,
                    "message": "这个压缩包也已加密，请继续输入它的密码。",
                }),
            )
        } else {
            unlock_page(state, access, None, false).await
        }
    } else if want_json {
        let status = if access
            .last_error
            .as_ref()
            .is_some_and(archive::ArchiveError::is_too_large)
        {
            StatusCode::PAYLOAD_TOO_LARGE
        } else if page.status() == StatusCode::NOT_FOUND {
            StatusCode::NOT_FOUND
        } else {
            StatusCode::BAD_REQUEST
        };
        let copy = access
            .last_error
            .as_ref()
            .map(|error| error.copy())
            .unwrap_or_else(|| archive::ArchiveError::new("压缩包无法预览").copy());
        json_response(
            status,
            serde_json::json!({
                "status": "error",
                "title": copy.title,
                "message": copy.message,
                "advice": copy.advice,
            }),
        )
    } else {
        page
    }
}

pub(super) async fn archive_unlock_route(
    State(state): State<AppState>,
    Query(query): Query<HashMap<String, String>>,
    request: Request,
) -> Response {
    if internal_marker(&query) != Some("archive") {
        let method = request.method().clone();
        let uri = request.uri().clone();
        let headers = request.headers().clone();
        return handle(State(state), method, uri, headers, Query(query)).await;
    }
    if request.method() != Method::POST {
        return text_response(StatusCode::METHOD_NOT_ALLOWED, "这个操作暂时不支持");
    }
    if state.safe || !state.plugins.preview(PreviewKind::Archive) {
        return text_response(StatusCode::NOT_FOUND, "Not Found");
    }
    let (parts, body) = request.into_parts();
    let headers = parts.headers;
    let want_json = headers
        .get(header::ACCEPT)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.contains("application/json"));
    let (form, target_rel, target_query) = match read_unlock_form(&state, want_json, body).await {
        Ok(parsed) => parsed,
        Err(response) => return response,
    };
    let Some(outer_request) = archive::detect(&state.root, target_rel.trim_end_matches('/')).await
    else {
        return unlock_form_error(
            &state,
            want_json,
            StatusCode::NOT_FOUND,
            "压缩包不存在或已移动",
        )
        .await;
    };
    unlock_response(
        &state,
        want_json,
        &headers,
        form,
        &target_rel,
        &target_query,
        outer_request,
    )
    .await
}

/// Walk to the target using the session grants plus the single candidate
/// password; a locked layer sets `access.pending` (or `bad_password`).
async fn unlock_attempt(
    state: &AppState,
    outer_request: &ArchiveRequest,
    raw_path: &str,
    query: &HashMap<String, String>,
    access: &mut ArchiveAccess,
) -> Result<(), Response> {
    let outer = match load_archive(state, outer_request, false, ServeMode::Preview, access).await {
        Ok(outer) => outer,
        Err(response) => return Err(*response),
    };
    if outer_request.entry_rel.trim_matches('/').is_empty() {
        return Ok(());
    }
    walk_archive(
        state,
        outer_request,
        outer,
        raw_path,
        query,
        false,
        ServeMode::Preview,
        access,
    )
    .await
    .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(pairs: &[(&str, &str)]) -> HeaderMap {
        let mut map = HeaderMap::new();
        for (name, value) in pairs {
            map.insert(
                axum::http::HeaderName::from_bytes(name.as_bytes()).unwrap(),
                axum::http::HeaderValue::from_str(value).unwrap(),
            );
        }
        map
    }

    #[test]
    fn form_parsing_decodes_plus_percent_and_unicode() {
        let form = parse_unlock_form(
            b"path=a.zip%2Fdocs%2F&query=download%3D1&password=p%2Bq+%E5%AF%86%E7%A0%81",
        )
        .unwrap();
        assert_eq!(form.path, "a.zip/docs/");
        assert_eq!(form.query, "download=1");
        assert_eq!(form.password.as_str(), "p+q 密码");
        assert!(parse_unlock_form(&[0xff]).is_err());
    }

    #[test]
    fn target_and_query_validation_reject_traversal_and_header_injection() {
        assert_eq!(normalize_target("/a.zip/docs/").unwrap(), "a.zip/docs/");
        for bad in ["", "../a.zip/", "a.zip/../b/", "a.zip\\b", "a.zip\0"] {
            assert!(normalize_target(bad).is_err(), "{bad:?}");
        }
        assert_eq!(normalize_query("?download=1").unwrap(), "download=1");
        for bad in ["a=1\r\nX: y", "a=1\n", "a=\u{4e2d}", "a=\u{7f}"] {
            assert!(normalize_query(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn referer_must_be_same_origin_and_inside_the_archive() {
        let inside = headers(&[
            ("host", "127.0.0.1:8000"),
            ("referer", "http://127.0.0.1:8000/a.zip/docs/?x=1#top"),
        ]);
        assert!(referer_inside_archive(&inside, "a.zip"));
        assert!(referer_inside_archive(&inside, "a.zip/"));
        let external = headers(&[
            ("host", "127.0.0.1:8000"),
            ("referer", "https://evil.example/a.zip/"),
        ]);
        assert!(!referer_inside_archive(&external, "a.zip"));
        let other = headers(&[
            ("host", "127.0.0.1:8000"),
            ("referer", "http://127.0.0.1:8000/b.zip/"),
        ]);
        assert!(!referer_inside_archive(&other, "a.zip"));
        let missing = headers(&[("host", "127.0.0.1:8000")]);
        assert!(!referer_inside_archive(&missing, "a.zip"));
        let different_port = headers(&[
            ("host", "127.0.0.1:8000"),
            ("referer", "http://127.0.0.1:8001/a.zip/"),
        ]);
        assert!(!referer_inside_archive(&different_port, "a.zip"));
    }

    #[test]
    fn reload_and_document_detection_follow_browser_headers() {
        assert!(is_reload(&headers(&[("cache-control", "max-age=0")])));
        assert!(is_reload(&headers(&[("cache-control", "no-cache")])));
        assert!(is_reload(&headers(&[("pragma", "no-cache")])));
        assert!(!is_reload(&headers(&[("cache-control", "no-store")])));
        assert!(!is_reload(&headers(&[])));

        assert!(is_document_request(&headers(&[])));
        assert!(is_document_request(&headers(&[(
            "sec-fetch-dest",
            "document"
        )])));
        assert!(!is_document_request(&headers(&[(
            "sec-fetch-dest",
            "image"
        )])));
        assert!(!is_document_request(&headers(&[(
            "sec-fetch-dest",
            "empty"
        )])));
    }

    #[test]
    fn prompt_cancel_goes_to_parent_or_outer_archive() {
        let root = ArchivePrompt::new("a.zip", "a.zip");
        assert_eq!(root.label, "a.zip");
        assert_eq!(root.cancel_href, "/");
        let nested_dir = ArchivePrompt::new("sub/a.zip", "sub/a.zip");
        assert_eq!(nested_dir.cancel_href, "/sub/");
        let inner = ArchivePrompt::new("outer.zip/inner.zip", "outer.zip");
        assert_eq!(inner.label, "inner.zip");
        assert_eq!(inner.cancel_href, "/outer.zip/");
    }

    #[test]
    fn session_cookie_parser_only_accepts_an_opaque_hex_value() {
        let good = headers(&[("cookie", "other=1; mirador_archive_unlock=abcd0123; x=y")]);
        assert_eq!(session_cookie(&good).as_deref(), Some("abcd0123"));
        for bad in ["mirador_archive_unlock=", "mirador_archive_unlock=secret"] {
            let value = session_cookie(&headers(&[("cookie", bad)]));
            assert!(value.is_none(), "{bad}: {value:?}");
        }
        assert!(session_cookie(&headers(&[])).is_none());
    }
}
