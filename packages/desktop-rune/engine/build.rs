//! Linux: the engine exports its `wl_display_connect`, `wl_display_disconnect`, `wl_proxy_get_user_data`,
//! `wl_proxy_add_listener` and `wl_proxy_marshal_flags` (the last in C, `src/native`), so GTK's
//! calls reach them before libwayland's, and its `gtk_clipboard_request_targets`, so WebKit's reach
//! it before GTK's (`webview_wayland`: GDK runs on the engine's own Wayland
//! connection and shares its data device).
fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=src/native/wl_marshal.c");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") && std::env::var_os("CARGO_FEATURE_WEBVIEW").is_some() {
        cc::Build::new().file("src/native/wl_marshal.c").cargo_metadata(false).compile("stella_wl_marshal");
        let out = std::env::var("OUT_DIR").expect("OUT_DIR");
        println!("cargo:rustc-link-search=native={out}");
        println!("cargo:rustc-link-lib=static:+whole-archive=stella_wl_marshal");
        for symbol in ["wl_display_connect", "wl_display_disconnect", "wl_proxy_get_user_data", "wl_proxy_add_listener", "wl_proxy_marshal_flags", "gtk_clipboard_request_targets"] {
            println!("cargo:rustc-link-arg-bins=-Wl,--export-dynamic-symbol={symbol}");
        }
    }
}
