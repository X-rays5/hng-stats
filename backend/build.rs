fn main() {
    println!("cargo:rerun-if-changed=migrations/");
    println!("cargo:rerun-if-changed=proto/");

    if std::env::var_os("PROTOC").is_none() {
        // Use the vendored protoc binary so local/CI/Docker builds don't need system protoc.
        match protoc_bin_vendored::protoc_bin_path() {
            Ok(protoc) => unsafe {
                std::env::set_var("PROTOC", protoc);
            },
            Err(err) => {
                eprintln!("vendored protoc unavailable: {err}");
                std::process::exit(1);
            }
        }
    }

    let mut config = prost_build::Config::new();
    if let Err(err) = config.compile_protos(&["proto/hng.proto"], &["proto/"]) {
        eprintln!("failed to compile proto definitions: {err}");
        std::process::exit(1);
    }
}
