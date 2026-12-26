//! Local browser version discovery. Chrome can leave this connection open
//! after sending a complete Content-Length response, even with Connection: close.
use crate::cdp::CdpClient;
use std::io::{Error, ErrorKind};
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;

const MAX_HEADER_BYTES: u64 = 16 * 1024;
const MAX_BODY_BYTES: u64 = 64 * 1024;

/// Reads the recorded CDP port, if any.
pub(super) fn recorded_cdp_port(profile: &std::path::Path) -> Option<u16> {
    let content = std::fs::read_to_string(profile.join("DevToolsActivePort")).ok()?;
    content.lines().next()?.trim().parse::<u16>().ok()
}

// Chrome writes its chosen port to DevToolsActivePort after launch.
pub(super) async fn wait_for_port(profile: &std::path::Path) -> Result<u16, String> {
    for _ in 0..100 {
        if let Some(port) = recorded_cdp_port(profile) {
            return Ok(port);
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Err("browser did not expose a debugging port".into())
}

/// Only a refused local connection signals an obsolete port record. Timeouts
/// and protocol failures may come from a live browser holding the profile.
pub(super) async fn connect(port: u16) -> Result<Option<CdpClient>, String> {
    let response = match probe(port).await {
        Ok(body) => body,
        Err(error) if error.kind() == ErrorKind::ConnectionRefused => return Ok(None),
        Err(error) => return Err(format!("cdp version: {error}")),
    };
    let version: serde_json::Value =
        serde_json::from_str(&response).map_err(|error| format!("cdp version parse: {error}"))?;
    let url = version["webSocketDebuggerUrl"]
        .as_str()
        .ok_or("cdp websocket url missing")?;
    CdpClient::connect(url).await.map(Some)
}

pub(super) async fn probe(port: u16) -> std::io::Result<String> {
    tokio::time::timeout(Duration::from_secs(5), async {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).await?;
        let request = format!(
            "GET /json/version HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
        );
        stream.write_all(request.as_bytes()).await?;
        read_response(stream).await
    })
    .await
    .map_err(|_| Error::new(ErrorKind::TimedOut, "cdp version request timed out"))?
}

async fn read_response(stream: impl AsyncRead + Unpin) -> std::io::Result<String> {
    let invalid = |message| Error::new(ErrorKind::InvalidData, message);
    let mut headers = BufReader::new(stream).take(MAX_HEADER_BYTES);
    let mut line = String::new();
    headers.read_line(&mut line).await?;
    if !line.starts_with("HTTP/1.") || line.split_whitespace().nth(1) != Some("200") {
        return Err(invalid("unexpected HTTP status"));
    }
    let mut length = None;
    loop {
        line.clear();
        if headers.read_line(&mut line).await? == 0 {
            return Err(invalid("incomplete or oversized response headers"));
        }
        if line == "\r\n" {
            break;
        }
        let (key, value) = line
            .split_once(':')
            .ok_or_else(|| invalid("invalid header"))?;
        if key.eq_ignore_ascii_case("transfer-encoding") {
            return Err(invalid("unsupported transfer encoding"));
        }
        if key.eq_ignore_ascii_case("content-length") {
            let bytes = value
                .trim()
                .parse::<u64>()
                .map_err(|_| invalid("invalid body length"))?;
            if bytes > MAX_BODY_BYTES || length.replace(bytes).is_some() {
                return Err(invalid("oversized or duplicate body length"));
            }
        }
    }

    // Without a length, accept a close-delimited body up to the same cap.
    let mut body = String::new();
    headers
        .into_inner()
        .take(length.unwrap_or(MAX_BODY_BYTES + 1))
        .read_to_string(&mut body)
        .await?;
    let received = body.len() as u64;
    if received > MAX_BODY_BYTES || length.is_some_and(|expected| expected != received) {
        return Err(invalid("incomplete or oversized version response"));
    }
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn finishes_on_content_length_with_an_open_connection() {
        let (mut peer, stream) = tokio::io::duplex(128);
        peer.write_all(b"HTTP/1.1 200 OK\r\ncOntEnt-LenGth:2\r\n\r\n{")
            .await
            .unwrap();
        let writer = tokio::spawn(async move {
            tokio::task::yield_now().await;
            peer.write_all(b"}").await.unwrap();
            peer
        });
        let result = tokio::time::timeout(Duration::from_secs(1), read_response(stream))
            .await
            .expect("should not wait for EOF")
            .unwrap();
        assert_eq!(result, "{}");
        drop(writer.await.unwrap());
    }

    #[tokio::test]
    async fn supports_close_delimited_responses_and_rejects_bad_framing() {
        assert_eq!(
            read_response(&b"HTTP/1.0 200 OK\r\n\r\n{}"[..])
                .await
                .unwrap(),
            "{}"
        );
        for wire in [
            "HTTP/1.1 404 Not Found\r\n\r\n{}",
            "HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\n{}",
            "HTTP/1.1 200 OK\r\nContent-Length: 999999\r\n\r\n",
            "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nContent-Length: 2\r\n\r\n{}",
            "HTTP/1.1 200 OK\r\nContent-Length: nope\r\n\r\n{}",
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n",
        ] {
            assert!(read_response(wire.as_bytes()).await.is_err());
        }
        let too_large = format!("HTTP/1.1 200 OK\r\n\r\n{}", "x".repeat(65537));
        assert!(read_response(too_large.as_bytes()).await.is_err());
    }
}
