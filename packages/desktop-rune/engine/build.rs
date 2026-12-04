//! Linux: the engine exports its `gtk_clipboard_request_targets` (`webhost::host`), so WebKit's
//! calls in the web host reach it before GTK's.
fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") && std::env::var_os("CARGO_FEATURE_WEBVIEW").is_some() {
        println!("cargo:rustc-link-arg-bins=-Wl,--export-dynamic-symbol=gtk_clipboard_request_targets");
    }
}
