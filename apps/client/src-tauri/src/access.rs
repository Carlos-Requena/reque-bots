use tauri::{Url, WebviewWindow};

pub(crate) fn trusted_window(window: &WebviewWindow) -> Result<(), &'static str> {
    let url = window.url().map_err(|_| "Window unavailable")?;
    if window.label() == "main" && url.scheme() == "tauri" && url.host_str() == Some("localhost") {
        return Ok(());
    }
    Err("Unavailable outside the installed app")
}

#[cfg(desktop)]
fn authorization_url(value: &str) -> bool {
    Url::parse(value).is_ok_and(|url| {
        url.scheme() == "https"
            && url.host_str() == Some("accounts.google.com")
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
            && url.path() == "/o/oauth2/v2/auth"
            && url.fragment().is_none()
    })
}

#[cfg(desktop)]
#[tauri::command]
pub(crate) fn open_google(window: WebviewWindow, url: String) -> Result<(), &'static str> {
    trusted_window(&window)?;
    if !authorization_url(&url) {
        return Err("Invalid sign-in URL");
    }
    let status = std::process::Command::new("/usr/bin/open")
        .arg(url)
        .status()
        .map_err(|_| "Browser unavailable")?;
    status.success().then_some(()).ok_or("Browser unavailable")
}

#[cfg(any(target_os = "ios", test))]
fn valid_pairing(value: &str, token: &str) -> bool {
    token.len() == 43
        && token
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
        && Url::parse(value).is_ok_and(|url| {
            url.scheme() == "https"
                && url.origin().ascii_serialization() == value
                && url.port() != Some(0)
                && url.host_str().is_some_and(|host| {
                    (host.ends_with(".ts.net") || host.ends_with(".local"))
                        && host.split('.').all(|label| {
                            (1..=63).contains(&label.len())
                                && !label.starts_with('-')
                                && !label.ends_with('-')
                                && label
                                    .bytes()
                                    .all(|c| c.is_ascii_alphanumeric() || c == b'-')
                        })
                })
        })
}

#[cfg(target_os = "ios")]
pub(crate) mod keychain {
    use super::*;
    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };

    const SERVICE: &str = "com.requena.bots.pairing";
    const ACCOUNT: &str = "paired-mac";
    const UNAVAILABLE: &str = "Keychain unavailable";

    #[derive(serde::Deserialize, serde::Serialize)]
    struct Device {
        url: String,
        token: String,
    }

    #[tauri::command]
    pub(crate) fn paired_token(
        window: WebviewWindow,
        url: String,
    ) -> Result<Option<String>, &'static str> {
        trusted_window(&window)?;
        match get_generic_password(SERVICE, ACCOUNT) {
            Ok(bytes) => {
                let device: Device = serde_json::from_slice(&bytes).map_err(|_| UNAVAILABLE)?;
                Ok((device.url == url && valid_pairing(&url, &device.token))
                    .then_some(device.token))
            }
            Err(error) if error.code() == -25300 => Ok(None),
            Err(_) => Err(UNAVAILABLE),
        }
    }

    #[tauri::command]
    pub(crate) fn save_pairing(
        window: WebviewWindow,
        url: String,
        token: String,
    ) -> Result<(), &'static str> {
        trusted_window(&window)?;
        if !valid_pairing(&url, &token) {
            return Err("Invalid pairing");
        }
        let bytes = serde_json::to_vec(&Device { url, token }).map_err(|_| UNAVAILABLE)?;
        set_generic_password(SERVICE, ACCOUNT, &bytes).map_err(|_| UNAVAILABLE)
    }

    #[tauri::command]
    pub(crate) fn forget_pairing(window: WebviewWindow) -> Result<(), &'static str> {
        trusted_window(&window)?;
        match delete_generic_password(SERVICE, ACCOUNT) {
            Ok(()) => Ok(()),
            Err(error) if error.code() == -25300 => Ok(()),
            Err(_) => Err(UNAVAILABLE),
        }
    }
}

#[cfg(all(test, desktop))]
mod tests {
    use super::{authorization_url, valid_pairing};

    #[test]
    fn restricts_keychain_pairs_to_canonical_private_origins_and_device_tokens() {
        let token = "_A-".repeat(14) + "z";
        assert!(valid_pairing("https://mac.example.ts.net", &token));
        assert!(valid_pairing("https://mac.local:4781", &token));
        assert!(!valid_pairing("https://mac.local", "short"));
        assert!(!valid_pairing("https://mac.local", &"+".repeat(43)));
        for value in [
            "http://mac.local",
            "https://mac.local:0",
            "https://mac.local/",
            "https://mac.ts.net@evil.local",
            "https://mac.ts.net.invalid",
            "https://-x.local",
        ] {
            assert!(!valid_pairing(value, &token));
        }
    }

    #[test]
    fn opens_only_google_authorization() {
        assert!(authorization_url(
            "https://accounts.google.com/o/oauth2/v2/auth?state=example"
        ));
        for base in [
            "http://accounts.google.com",
            "https://accounts.google.com.example.org",
            "https://accounts.google.com@evil.example",
            "https://accounts.google.com:444",
        ] {
            assert!(!authorization_url(&format!("{base}/o/oauth2/v2/auth")));
        }
        assert!(!authorization_url("https://accounts.google.com/signout"));
    }
}
