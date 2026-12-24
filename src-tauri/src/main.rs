// On Windows, prevents a console window from opening behind the app.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    guaita_lib::run()
}
