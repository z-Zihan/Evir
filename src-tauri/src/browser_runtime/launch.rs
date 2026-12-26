use super::{version, CdpClient};
use std::path::Path;
use tokio::process::{Child, Command};

pub(super) async fn adopt(profile: &Path) -> Result<Option<CdpClient>, String> {
    let Some(port) = version::recorded_cdp_port(profile) else {
        return Ok(None);
    };
    if let Some(client) = version::connect(port).await? {
        return Ok(Some(client));
    }
    // Let Chrome arbitrate its own Singleton locks. A dead CDP port alone
    // cannot tell us whether another process is still using this profile.
    if version::recorded_cdp_port(profile) != Some(port) {
        return Err("browser debugging port changed during discovery".into());
    }
    std::fs::remove_file(profile.join("DevToolsActivePort"))
        .map_err(|error| format!("could not clear stale debugging port: {error}"))?;
    Ok(None)
}

/// Kill only an unfinished launch. After CDP connects a later runtime may
/// adopt this same browser before the previous Child handle is dropped.
pub(super) struct PendingBrowser(Option<Child>);

impl PendingBrowser {
    pub(super) fn spawn(command: &mut Command) -> Result<Self, String> {
        command
            .spawn()
            .map(|child| Self(Some(child)))
            .map_err(|error| format!("browser launch failed: {error}"))
    }

    pub(super) fn ready(mut self) -> Child {
        self.0.take().expect("pending browser owns its child")
    }
}

impl Drop for PendingBrowser {
    fn drop(&mut self) {
        if let Some(child) = self.0.as_mut() {
            let _ = child.start_kill();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test]
    async fn failed_response_from_live_port_preserves_profile() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let profile = std::env::temp_dir().join(format!("evir-cdp-{}-{port}", std::process::id()));
        fs::create_dir(&profile).unwrap();
        let files = [
            "DevToolsActivePort",
            "SingletonLock",
            "SingletonSocket",
            "SingletonCookie",
        ];
        for file in files {
            fs::write(profile.join(file), port.to_string()).unwrap();
        }
        let reply = async {
            let (mut peer, _) = listener.accept().await.unwrap();
            peer.read_exact(&mut [0; 4]).await.unwrap();
            peer.write_all(b"HTTP/1.1 503 Busy\r\nContent-Length: 0\r\n\r\n")
                .await
                .unwrap();
        };
        let (result, ()) = tokio::join!(adopt(&profile), reply);
        let preserved = files.map(|file| profile.join(file).exists());
        fs::remove_dir_all(&profile).unwrap();
        assert_eq!(preserved, [true; 4]);
        assert!(result.is_err());
    }

    #[cfg(unix)]
    fn pending_process() -> PendingBrowser {
        use std::process::Stdio;
        PendingBrowser::spawn(
            Command::new("/bin/cat")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped()),
        )
        .unwrap()
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn dropping_pending_launch_terminates_child() {
        let mut pending = pending_process();
        let child = pending.0.as_mut().unwrap();
        let input = child.stdin.take().unwrap();
        let mut output = child.stdout.take().unwrap();
        drop(pending);
        // Keep stdin open. Only process exit can close the stdout pipe.
        let read = tokio::time::timeout(std::time::Duration::from_secs(2), output.read_u8())
            .await
            .unwrap();
        drop(input);
        assert_eq!(read.unwrap_err().kind(), std::io::ErrorKind::UnexpectedEof);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn dropping_old_handle_after_reconnection_keeps_browser_alive() {
        // A pipe round trip proves the process survives replacing the runtime
        // after a disconnected WebSocket, without launching a real browser.
        let mut child = pending_process().ready();
        let mut input = child.stdin.take().unwrap();
        let mut output = child.stdout.take().unwrap();
        drop(child);
        let sent = input.write_all(b"still running").await;
        drop(input);
        let mut received = String::new();
        output.read_to_string(&mut received).await.unwrap();
        sent.unwrap();
        assert_eq!(received, "still running");
    }
}
