use std::sync::LazyLock;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha2::{Digest, Sha256};

/// Static map layout generated from the client WarDatabase and embedded in the
/// backend binary so the frontend and backend always use the same version.
const WAR_MAP_JSON: &str = include_str!("../assets/warMap.json");
const ARMY_COMPOSITION_JSON: &str = include_str!("../assets/armyComposition.json");

struct WardataAsset {
    body: String,
    etag: String,
}

static WARDATA: LazyLock<WardataAsset> = LazyLock::new(|| {
    let body = format!(r#"{{"warMap":{WAR_MAP_JSON},"armyComposition":{ARMY_COMPOSITION_JSON}}}"#);
    let digest = Sha256::digest(body.as_bytes());
    let etag = format!("\"{}\"", URL_SAFE_NO_PAD.encode(digest));
    WardataAsset { body, etag }
});

pub fn body() -> &'static str {
    WARDATA.body.as_str()
}

pub fn etag() -> &'static str {
    WARDATA.etag.as_str()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use std::collections::HashSet;

    #[test]
    fn embedded_wardata_is_valid_and_consistent() {
        let data: Value = serde_json::from_str(body()).expect("embedded wardata JSON");
        let war_map = &data["warMap"];
        let battlefields = war_map["battlefields"]
            .as_array()
            .expect("battlefields array");
        assert!(battlefields.len() > 1000);

        let ids: HashSet<&str> = battlefields
            .iter()
            .filter_map(|battlefield| battlefield["id"].as_str())
            .collect();
        assert_eq!(ids.len(), battlefields.len());

        let capitals = war_map["capitals"].as_array().expect("capitals array");
        assert!(!capitals.is_empty());
        for capital in capitals {
            let id = capital["battlefieldId"]
                .as_str()
                .expect("capital battlefield");
            assert!(
                ids.contains(id),
                "capital references unknown battlefield {id}"
            );
        }

        let connections = war_map["connections"]
            .as_array()
            .expect("connections array");
        assert!(!connections.is_empty());
        for connection in connections {
            let from = connection["from"].as_str().expect("connection from");
            let to = connection["to"].as_str().expect("connection to");
            assert!(
                ids.contains(from),
                "connection references unknown battlefield {from}"
            );
            assert!(
                ids.contains(to),
                "connection references unknown battlefield {to}"
            );
        }

        let templates = data["armyComposition"]["templates"]
            .as_object()
            .expect("army composition templates");
        assert!(!templates.is_empty());
        assert!(etag().starts_with('"') && etag().ends_with('"'));
    }
}
