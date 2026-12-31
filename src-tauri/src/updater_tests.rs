use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use tauri::test::{mock_builder, mock_context, noop_assets};
use tauri_plugin_updater::{Error, Updater, UpdaterExt};

// Public fixture from tauri-plugin-updater 2.14.1, src/updater.rs, offline_tests
// (Apache-2.0 OR MIT). The payload is b"test", signed for version 2.0.0.
const PUBLIC_KEY: &str = "untrusted comment: minisign public key: A49EF4746FA6E6D7\n\
    RWTX5qZvdPSepDGWg2bz8n6ArQnBMwgQK1geVosorcbLzcunD+KJ+cYe";
const SIGNATURE: &str = "untrusted comment: signature from tauri secret key\n\
    RUTX5qZvdPSepPF2zsjvP/L/TQtBLRnWRvaq+4omK1UEugtQp/USrGiI1v762sDy3id3aor7bRC9ETyeot6lMHHrWoZ5hjUM1Qc=\n\
    trusted comment: timestamp:1791649051\tfile:payload\tversion:2.0.0\n\
    DDq2CLOEl5cQmC2eJRHlnZPVViOZsu1CjpPKQoei4A/XBfkDqGO0B+QMrcrHgEQ5qV3mne75tdFWhJpqUXh9AA==";

fn updater() -> Updater {
    let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    let mut plugin = config["plugins"]["updater"].clone();
    // restore_update always checks signed versions, so check the online policy separately.
    assert_eq!(plugin["requireSignedVersion"], true);
    plugin["pubkey"] = json!(STANDARD.encode(PUBLIC_KEY));
    let mut context = mock_context(noop_assets());
    context.package_info_mut().version = "1.9.0".parse().unwrap();
    context
        .config_mut()
        .plugins
        .0
        .insert("updater".into(), plugin);
    let app = mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .unwrap();
    super::stable_updater(app.updater_builder())
        .target("windows-x86_64-nsis")
        .configure_client(|_| panic!("unexpected network request"))
        .build()
        .unwrap()
}

fn manifest(version: &str) -> Value {
    json!({
        "version": version,
        "platforms": { "windows-x86_64-nsis": {
            "url": "https://example.invalid/fixture.exe",
            "signature": STANDARD.encode(SIGNATURE)
        }}
    })
}

#[test]
fn signed_package_must_match_both_bytes_and_announced_version() {
    let updater = updater();
    let update = updater.restore_update(manifest("2.0.0")).unwrap().unwrap();
    update.verify(b"test").unwrap();
    assert!(matches!(update.verify(b"Test"), Err(Error::Minisign(_))));
    let forged = updater.restore_update(manifest("2.0.1")).unwrap().unwrap();
    assert!(matches!(
        forged.verify(b"test"),
        Err(Error::SignedVersionMismatch { .. })
    ));
}

#[test]
fn only_newer_stable_releases_are_offered() {
    let updater = updater();
    for version in ["1.9.0", "1.8.99", "2.0.0-beta.1"] {
        assert!(updater.restore_update(manifest(version)).unwrap().is_none());
    }
}

#[test]
fn package_must_come_from_the_announced_github_release() {
    let source = "https://github.com/edwardlewis35/hurricaneTerm/releases/download/v2.0.0/app.exe";
    let url = tauri::Url::parse(source).unwrap();
    super::check_source("2.0.0", &url, SIGNATURE).unwrap();
    assert!(super::check_source("2.0.0", &url, "  ").is_err());
    assert!(super::check_source("2.0.1", &url, SIGNATURE).is_err());
    for wrong in [
        source.replace("https:", "http:"),
        source.replace("github.com", "github.com.example.invalid"),
        source.replace("edwardlewis35", "another-owner"),
        source.replace("hurricaneTerm", "another-project"),
        source.replace("v2.0.0", "v2.0.01"),
    ] {
        let url = tauri::Url::parse(&wrong).unwrap();
        assert!(super::check_source("2.0.0", &url, SIGNATURE).is_err());
    }
}
