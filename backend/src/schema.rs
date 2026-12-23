// Schema is queried through Diesel SQL queries; table definitions are managed in migrations/.
diesel::table! {
    samples (id) {
        id -> BigSerial,
        captured_at -> BigInt,
        ok -> SmallInt,
    }
}

diesel::table! {
    sample_raw_snapshots (captured_at) {
        captured_at -> BigInt,
        ok -> SmallInt,
        raw_json -> Jsonb,
    }
}

diesel::table! {
    monitor_samples (captured_at) {
        captured_at -> BigInt,
    }
}

diesel::table! {
    server_samples (id) {
        id -> BigSerial,
        captured_at -> BigInt,
        server_type -> Text,
        address -> Text,
    }
}

diesel::allow_tables_to_appear_in_same_query!(samples, sample_raw_snapshots, monitor_samples, server_samples);
