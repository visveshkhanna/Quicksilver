//! The Quicksilver desktop binary.

// Without this, a release build on Windows opens a console window beside the app.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `quicksilver mcp`: carry MCP between an agent's stdin and stdout and
    // the running app, without opening a window.
    if std::env::args().nth(1).as_deref() == Some("mcp") {
        std::process::exit(quicksilver_lib::mcp_bridge());
    }
    quicksilver_lib::run();
}
