mod card_text;
mod commands;
mod segment;
mod utils;

use commands::{
  delete_file, find_card_text, generate_cardlist, library_fetch, library_find, list_files, path_exists,
  read_text_file, rename_file, save_base64_file, save_text_file, thumbnail_find, thumbnail_save,
  trace_card_text, download_object_model, object_model_ready, prepare_object_select, select_colour,
  select_object,
};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_updater::Builder::new().build())
    .plugin(tauri_plugin_process::init())
    .plugin(tauri_plugin_store::Builder::default().build())
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .invoke_handler(tauri::generate_handler![
      generate_cardlist,
      library_find,
      library_fetch,
      thumbnail_find,
      thumbnail_save,
      save_text_file,
      save_base64_file,
      read_text_file,
      path_exists,
      list_files,
      delete_file,
      rename_file,
      find_card_text,
      trace_card_text,
      object_model_ready,
      download_object_model,
      prepare_object_select,
      select_object,
      select_colour
    ])
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
}
