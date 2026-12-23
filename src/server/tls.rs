use super::*;

pub fn load_tls(cert_path: &Path, key_path: &Path) -> anyhow::Result<tokio_rustls::TlsAcceptor> {
    let cert_bytes = std::fs::read(cert_path)
        .with_context(|| format!("无法读取 TLS 证书: {}", cert_path.display()))?;
    let certs = rustls::pki_types::CertificateDer::pem_slice_iter(&cert_bytes)
        .collect::<Result<Vec<_>, _>>()
        .with_context(|| format!("无法解析 TLS 证书: {}", cert_path.display()))?;
    if certs.is_empty() {
        anyhow::bail!("TLS 证书文件不包含有效证书: {}", cert_path.display());
    }
    let key_bytes = std::fs::read(key_path)
        .with_context(|| format!("无法读取 TLS 私钥: {}", key_path.display()))?;
    let key = rustls::pki_types::PrivateKeyDer::from_pem_slice(&key_bytes)
        .with_context(|| format!("无法解析 TLS 私钥: {}", key_path.display()))?;
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .context("TLS 协议版本初始化失败")?
        .with_no_client_auth()
        .with_single_cert(certs, key)
        .context("TLS 证书与私钥不匹配或格式无效")?;
    Ok(tokio_rustls::TlsAcceptor::from(Arc::new(config)))
}

pub(super) fn host_has_port(host: &str) -> bool {
    if host.starts_with('[') {
        return host
            .find(']')
            .is_some_and(|end| host[end + 1..].starts_with(':'));
    }
    host.rsplit_once(':').is_some_and(|(name, port)| {
        !name.is_empty() && !port.is_empty() && port.chars().all(|ch| ch.is_ascii_digit())
    })
}

/// Build the 308 redirect response for a plaintext HTTP request arriving on a
/// TLS listener port. Returns None when the request line is malformed or the
/// Host header contains unsafe characters.
pub(super) fn https_redirect_response(
    request: &str,
    local: std::net::SocketAddr,
) -> Option<String> {
    let first_line = request.lines().next()?.trim_end_matches('\r');
    let mut parts = first_line.split_whitespace();
    let _method = parts.next()?;
    let target = parts.next()?;
    if target.is_empty() || target.chars().any(|ch| ch.is_control()) {
        return None;
    }
    let mut host: Option<&str> = None;
    for line in request.lines().skip(1) {
        let line = line.trim_end_matches('\r');
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':')
            && name.trim().eq_ignore_ascii_case("host")
        {
            let value = value.trim();
            if value.is_empty() {
                continue;
            }
            if value.chars().any(|ch| {
                ch.is_control() || ch.is_whitespace() || matches!(ch, '/' | '\\' | '@' | '?' | '#')
            }) {
                return None;
            }
            host = Some(value);
            break;
        }
    }
    let fallback = format_addr(&local.ip().to_string(), local.port());
    let authority = match host {
        Some(value) if host_has_port(value) => value.to_string(),
        Some(value) => {
            if local.port() == 443 {
                value.to_string()
            } else {
                format!("{value}:{}", local.port())
            }
        }
        None => fallback,
    };
    let path = if let Some(rest) = target
        .strip_prefix("http://")
        .or_else(|| target.strip_prefix("https://"))
    {
        match rest.find(['/', '?']) {
            Some(index) if rest.as_bytes()[index] == b'/' => rest[index..].to_string(),
            Some(index) => format!("/{}", &rest[index..]),
            None => "/".to_string(),
        }
    } else if target.starts_with('/') {
        target.to_string()
    } else {
        format!("/{target}")
    };
    let location = format!("https://{authority}{path}");
    Some(format!(
        "HTTP/1.1 308 Permanent Redirect\r\nLocation: {location}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    ))
}

pub(super) async fn handle_plain_http(mut stream: tokio::net::TcpStream) {
    let local = stream
        .local_addr()
        .unwrap_or_else(|_| std::net::SocketAddr::from(([127, 0, 0, 1], 443)));
    let mut buffer = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    loop {
        match stream.read(&mut chunk).await {
            Ok(0) => break,
            Ok(read) => {
                buffer.extend_from_slice(&chunk[..read]);
                if buffer.windows(4).any(|window| window == b"\r\n\r\n") || buffer.len() >= 8192 {
                    break;
                }
            }
            Err(_) => return,
        }
    }
    let request = String::from_utf8_lossy(&buffer);
    if let Some(response) = https_redirect_response(&request, local) {
        let _ = stream.write_all(response.as_bytes()).await;
        let _ = stream.shutdown().await;
    }
}

const TLS_PEEK_TIMEOUT: Duration = Duration::from_secs(5);
const TLS_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
const TLS_MAX_HANDSHAKES: usize = 128;

pub(super) struct TlsListener {
    accepted: tokio::sync::mpsc::UnboundedReceiver<(
        tokio_rustls::server::TlsStream<tokio::net::TcpStream>,
        std::net::SocketAddr,
    )>,
    local_addr: Result<std::net::SocketAddr, String>,
    accept_task: tokio::task::JoinHandle<()>,
}

impl TlsListener {
    pub(super) fn new(tcp: tokio::net::TcpListener, acceptor: tokio_rustls::TlsAcceptor) -> Self {
        let local_addr = tcp.local_addr().map_err(|error| error.to_string());
        let (tx, accepted) = tokio::sync::mpsc::unbounded_channel();
        let semaphore = Arc::new(tokio::sync::Semaphore::new(TLS_MAX_HANDSHAKES));
        let accept_task = tokio::spawn(async move {
            loop {
                let (stream, addr) = match tcp.accept().await {
                    Ok(ok) => ok,
                    Err(_) => continue,
                };
                let acceptor = acceptor.clone();
                let tx = tx.clone();
                let Ok(permit) = semaphore.clone().acquire_owned().await else {
                    return;
                };
                tokio::spawn(async move {
                    let permit = permit;
                    let mut first = [0u8; 1];
                    let peek =
                        tokio::time::timeout(TLS_PEEK_TIMEOUT, stream.peek(&mut first)).await;
                    match peek {
                        Ok(Ok(1)) if first[0] == 0x16 => {
                            if let Ok(Ok(tls)) =
                                tokio::time::timeout(TLS_HANDSHAKE_TIMEOUT, acceptor.accept(stream))
                                    .await
                            {
                                let _ = tx.send((tls, addr));
                            }
                        }
                        Ok(Ok(0)) | Ok(Err(_)) | Err(_) => {}
                        Ok(Ok(_)) => {
                            tokio::spawn(async move {
                                let _permit = permit;
                                let _ = tokio::time::timeout(
                                    TLS_PEEK_TIMEOUT,
                                    handle_plain_http(stream),
                                )
                                .await;
                            });
                        }
                    }
                });
            }
        });
        Self {
            accepted,
            local_addr,
            accept_task,
        }
    }
}

impl Drop for TlsListener {
    fn drop(&mut self) {
        self.accept_task.abort();
    }
}

impl Listener for TlsListener {
    type Io = tokio_rustls::server::TlsStream<tokio::net::TcpStream>;
    type Addr = std::net::SocketAddr;

    async fn accept(&mut self) -> (Self::Io, Self::Addr) {
        if let Some(accepted) = self.accepted.recv().await {
            return accepted;
        }
        std::future::pending().await
    }

    fn local_addr(&self) -> std::io::Result<Self::Addr> {
        match &self.local_addr {
            Ok(addr) => Ok(*addr),
            Err(message) => Err(std::io::Error::other(message.clone())),
        }
    }
}
