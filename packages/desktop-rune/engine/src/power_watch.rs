//! `power.watch`: listens for `org.freedesktop.login1` `PrepareForSleep` signals on the Linux
//! system bus and emits `{t:"power", kind:"suspend"|"resume"}` to the host, avoiding a separate
//! `gdbus monitor` child process.

#[cfg(target_os = "linux")]
pub fn start(rid: Option<u64>) {
    use std::sync::atomic::{AtomicBool, Ordering};
    static STARTED: AtomicBool = AtomicBool::new(false);
    if STARTED.swap(true, Ordering::SeqCst) {
        crate::engine::reply(rid, Ok(serde_json::Value::Bool(true)));
        return;
    }
    let spawned = std::thread::Builder::new().name("stella-power-watch".into()).spawn(move || {
        use zbus::blocking::{Connection, Proxy};
        let connect = || -> Result<_, zbus::Error> {
            let conn = Connection::system()?;
            let proxy = Proxy::new(&conn, "org.freedesktop.login1", "/org/freedesktop/login1", "org.freedesktop.login1.Manager")?;
            let signals = proxy.receive_signal("PrepareForSleep")?;
            Ok((conn, proxy, signals))
        };
        match connect() {
            Ok((_conn, _proxy, signals)) => {
                crate::engine::reply_any_thread(rid, Ok(serde_json::Value::Bool(true)));
                for signal in signals {
                    if let Ok(sleeping) = signal.body().deserialize::<bool>() {
                        let kind = if sleeping { "suspend" } else { "resume" };
                        crate::windows::send_any_thread(serde_json::json!({ "t": "power", "kind": kind }));
                    }
                }
                STARTED.store(false, Ordering::SeqCst);
            }
            Err(e) => {
                STARTED.store(false, Ordering::SeqCst);
                crate::engine::reply_any_thread(rid, Err(format!("power.watch: {e}")));
            }
        }
    });
    if let Err(e) = spawned {
        STARTED.store(false, Ordering::SeqCst);
        crate::engine::reply(rid, Err(format!("power.watch: {e}")));
    }
}

#[cfg(not(target_os = "linux"))]
pub fn start(rid: Option<u64>) {
    crate::engine::reply(rid, Err("power.watch: unsupported platform".to_owned()));
}
