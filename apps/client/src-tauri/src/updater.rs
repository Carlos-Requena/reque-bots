use crate::access::trusted_window;
use tauri::{AppHandle, WebviewWindow};

const RELEASES: &str = "https://github.com/Carlos-Requena/reque-bots/releases/";

fn release_url(value: &str) -> bool {
    value.strip_prefix(RELEASES).is_some_and(|path| {
        path.split('/').all(|segment| {
            !segment.is_empty()
                && !segment.starts_with('.')
                && segment
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
        })
    })
}

#[tauri::command]
pub(crate) fn app_version(app: AppHandle, window: WebviewWindow) -> Result<String, &'static str> {
    trusted_window(&window)?;
    Ok(app.package_info().version.to_string())
}

#[tauri::command]
pub(crate) fn open_release_url(window: WebviewWindow, url: String) -> Result<(), &'static str> {
    trusted_window(&window)?;
    if !release_url(&url) {
        return Err("Invalid release URL");
    }
    open_in_browser(&window, url)
}

#[cfg(desktop)]
pub(crate) fn open_in_browser(_window: &WebviewWindow, url: String) -> Result<(), &'static str> {
    let status = std::process::Command::new("/usr/bin/open")
        .arg(url)
        .status()
        .map_err(|_| "Browser unavailable")?;
    status.success().then_some(()).ok_or("Browser unavailable")
}

#[cfg(target_os = "ios")]
pub(crate) fn open_in_browser(window: &WebviewWindow, url: String) -> Result<(), &'static str> {
    use objc2::MainThreadMarker;
    use objc2_foundation::{NSDictionary, NSString, NSURL};
    use objc2_ui_kit::UIApplication;

    window
        .run_on_main_thread(move || {
            let (Some(main), Some(url)) = (
                MainThreadMarker::new(),
                NSURL::URLWithString(&NSString::from_str(&url)),
            ) else {
                return;
            };
            // SAFETY: the options dictionary is empty, so it holds no value of a wrong type.
            unsafe {
                UIApplication::sharedApplication(main).openURL_options_completionHandler(
                    &url,
                    &NSDictionary::new(),
                    None,
                );
            }
        })
        .map_err(|_| "Browser unavailable")
}

#[cfg(desktop)]
pub(crate) mod desktop {
    use super::*;
    use std::time::Duration;
    use tauri_plugin_updater::{Error, Update, UpdaterExt};

    const CHECK_TIMEOUT: Duration = Duration::from_secs(15);
    const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(15 * 60);

    #[derive(serde::Serialize)]
    #[serde(tag = "status", rename_all = "snake_case")]
    pub(crate) enum DesktopUpdate {
        Unconfigured,
        NoRelease,
        UpToDate,
        Available { manifest: serde_json::Value },
    }

    fn signing_key_configured(updater: Option<&serde_json::Value>) -> bool {
        updater
            .and_then(|config| config.get("pubkey"))
            .and_then(serde_json::Value::as_str)
            .is_some_and(|key| !key.trim().is_empty())
    }

    fn configured(app: &AppHandle) -> bool {
        signing_key_configured(app.config().plugins.0.get("updater"))
    }

    fn describe(error: &Error) -> &'static str {
        match error {
            Error::Minisign(_)
            | Error::Base64(_)
            | Error::SignatureUtf8(_)
            | Error::SignedVersionMismatch { .. }
            | Error::MissingSignedVersion => {
                "The update signature is not valid, so nothing was installed."
            }
            Error::TargetNotFound(_) | Error::TargetsNotFound(_) => {
                "This release has no build for this computer."
            }
            Error::Reqwest(_) | Error::Network(_) => {
                "Cannot reach GitHub. Check your connection and retry."
            }
            Error::Serialization(_) | Error::Semver(_) | Error::UrlParse(_) => {
                "The published update information is not valid."
            }
            _ => "The update failed. Move the app to Applications and retry, or open the release.",
        }
    }

    async fn find(app: &AppHandle) -> Result<Option<Update>, Error> {
        app.updater_builder()
            .timeout(CHECK_TIMEOUT)
            .build()?
            .check()
            .await
    }

    #[tauri::command]
    pub(crate) async fn check_desktop_update(
        app: AppHandle,
        window: WebviewWindow,
    ) -> Result<DesktopUpdate, &'static str> {
        trusted_window(&window)?;
        if !configured(&app) {
            return Ok(DesktopUpdate::Unconfigured);
        }
        match find(&app).await {
            Ok(Some(update)) => Ok(DesktopUpdate::Available {
                manifest: update.raw_json,
            }),
            Ok(None) => Ok(DesktopUpdate::UpToDate),
            Err(Error::ReleaseNotFound) => Ok(DesktopUpdate::NoRelease),
            Err(error) => Err(describe(&error)),
        }
    }

    #[tauri::command]
    pub(crate) async fn install_desktop_update(
        app: AppHandle,
        window: WebviewWindow,
        version: String,
    ) -> Result<(), &'static str> {
        trusted_window(&window)?;
        if !configured(&app) {
            return Err("Update signing is not set up in this build.");
        }
        let mut update = find(&app)
            .await
            .map_err(|error| describe(&error))?
            .filter(|update| update.version == version)
            .ok_or("The published release changed. Check for updates again.")?;
        if !release_url(update.download_url.as_str()) {
            return Err("The published update information is not valid.");
        }
        update.timeout = Some(DOWNLOAD_TIMEOUT);
        update
            .download_and_install(|_, _| {}, || {})
            .await
            .map_err(|error| describe(&error))?;
        app.request_restart();
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::signing_key_configured;
        use serde_json::{json, Value};

        #[test]
        fn requires_a_public_key_before_updating() {
            assert!(signing_key_configured(Some(&json!({ "pubkey": "key" }))));
            for config in [json!({ "pubkey": "" }), json!({ "pubkey": " " }), json!({})] {
                assert!(!signing_key_configured(Some(&config)));
            }
            assert!(!signing_key_configured(None));
        }

        #[test]
        fn ships_a_strict_updater_config() {
            let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
            let updater: tauri_plugin_updater::Config =
                serde_json::from_value(config["plugins"]["updater"].clone()).unwrap();
            assert!(updater.require_signed_version);
            assert!(!updater.allow_downgrades);
            assert!(!updater.dangerous_insecure_transport_protocol);
            assert!(!updater.dangerous_accept_invalid_certs);
            assert!(!updater.dangerous_accept_invalid_hostnames);
            let endpoints: Vec<_> = updater.endpoints.iter().map(|url| url.as_str()).collect();
            assert_eq!(
                endpoints,
                ["https://github.com/Carlos-Requena/reque-bots/releases/latest/download/latest.json"]
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::release_url;

    #[test]
    fn opens_only_upstream_releases() {
        let base = "https://github.com/Carlos-Requena/reque-bots/releases/";
        for path in [
            "latest",
            "tag/v1.0.1",
            "tag/v1.1.0-alpha.1",
            "download/v1.0.1/Requena-Bots_1.0.1.ipa",
        ] {
            assert!(release_url(&format!("{base}{path}")));
        }
        for path in [
            "",
            "/latest",
            "tag/",
            "tag//v1.0.1",
            "../../../evil/repo",
            "tag/../../issues",
            "tag/%2e%2e/evil",
            "tag\\v1.0.1",
            "tag/v1.0.1#fragment",
            "tag/v1.0.1?next=evil",
            "tag/v1.0.1 --args",
            "tag/v1.0.1\n",
            "tag/v1.0.1é",
        ] {
            assert!(!release_url(&format!("{base}{path}")), "{path}");
        }
        for value in [
            "http://github.com/Carlos-Requena/reque-bots/releases/latest",
            "https://github.com:444/Carlos-Requena/reque-bots/releases/latest",
            "https://user:secret@github.com/Carlos-Requena/reque-bots/releases/latest",
            "https://github.com@evil.example/Carlos-Requena/reque-bots/releases/latest",
            "https://github.com.evil.example/Carlos-Requena/reque-bots/releases/latest",
            "https://github.com/evil/reque-bots/releases/latest",
            "https://github.com/Carlos-Requena/reque-bots/releases",
            "file:///Applications",
            "-a Terminal",
            "",
        ] {
            assert!(!release_url(value), "{value}");
        }
    }
}
