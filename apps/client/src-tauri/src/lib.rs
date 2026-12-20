mod access;
#[cfg(desktop)]
mod daemon;
#[cfg(desktop)]
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder.invoke_handler(tauri::generate_handler![
        daemon::get_local_daemon_connection,
        access::open_google
    ]);
    #[cfg(target_os = "ios")]
    let builder = builder.invoke_handler(tauri::generate_handler![
        access::keychain::paired_token,
        access::keychain::save_pairing,
        access::keychain::forget_pairing
    ]);
    let app = builder
        .setup(|app| {
            #[cfg(desktop)]
            app.manage(daemon::LocalDaemon::start(app));
            tauri::WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                .on_download(|_, _| true)
                .build()?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Failed to build Requena Bots");
    app.run(|_app, _event| {
        #[cfg(desktop)]
        if matches!(_event, tauri::RunEvent::Exit) {
            if let Some(daemon) = _app.try_state::<daemon::LocalDaemon>() {
                daemon.stop();
            }
        }
    });
}
