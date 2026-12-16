#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            tauri::WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                .on_download(|_, _| true)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Failed to run Requena Bots");
}
