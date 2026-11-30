//! Importing connections saved by other database clients. Each client is a
//! [`Source`] with a module of its own that finds its files, describes what
//! is there ([`scan`], never handing a password out) and saves the chosen
//! connections as profiles ([`import`], reading the files again so passwords
//! go only to the store). Adding a client is adding a variant here and its
//! module.

use std::path::PathBuf;

use qs_core::Engine;
use qs_store::{Profile, Store};
use serde::{Deserialize, Serialize};

use crate::dbeaver;

/// A client Quicksilver can import connections from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, rename = "ImportSource")]
#[serde(rename_all = "camelCase")]
pub enum Source {
    /// DBeaver (Community and PRO), from its workspace files.
    Dbeaver,
}

impl Source {
    /// Every client, in the order they are offered.
    pub const ALL: &[Source] = &[Source::Dbeaver];

    /// Its name, as people know it.
    pub fn name(self) -> &'static str {
        match self {
            Source::Dbeaver => "DBeaver",
        }
    }

    /// Where its files are on this machine (only those that exist).
    pub fn locations(self) -> Vec<PathBuf> {
        match self {
            Source::Dbeaver => dbeaver::default_workspaces(),
        }
    }
}

/// A client, and whether its files are on this machine.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, rename = "ImportSourceInfo")]
#[serde(rename_all = "camelCase")]
pub struct SourceInfo {
    /// Which client.
    pub source: Source,
    /// Its name.
    pub name: String,
    /// Whether its files were found.
    pub found: bool,
}

/// Every client, and whether each is on this machine.
pub fn sources() -> Vec<SourceInfo> {
    Source::ALL
        .iter()
        .map(|&source| SourceInfo {
            source,
            name: source.name().to_owned(),
            found: !source.locations().is_empty(),
        })
        .collect()
}

/// Describes the connections `source` has saved, marking those `existing`
/// profiles already point at and those whose engine `supported` says this
/// build cannot connect to.
pub fn scan(source: Source, existing: &[Profile], supported: &dyn Fn(Engine) -> bool) -> Scan {
    match source {
        Source::Dbeaver => dbeaver::scan(&source.locations(), existing, supported),
    }
}

/// Saves the connections of `source` named by `keys` (from [`scan`]) as
/// profiles, with their saved passwords when `passwords` is set.
pub fn import(
    store: &Store,
    source: Source,
    keys: &[String],
    passwords: bool,
    supported: &dyn Fn(Engine) -> bool,
) -> Imported {
    match source {
        Source::Dbeaver => dbeaver::import(store, &source.locations(), keys, passwords, supported),
    }
}

/// What a look for another client's saved connections found. It never holds a
/// password.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, rename = "ImportScan")]
#[serde(rename_all = "camelCase")]
pub struct Scan {
    /// Whether the client's files were found at all.
    pub found: bool,
    /// Where they were read from.
    pub locations: Vec<PathBuf>,
    /// Every connection found, importable or not.
    pub candidates: Vec<Candidate>,
    /// Things to tell the user about the scan as a whole, such as
    /// credentials that could not be read.
    pub notes: Vec<String>,
}

/// One saved connection, as offered for import.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, rename = "ImportCandidate")]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    /// Names it for [`import`], within its client.
    pub key: String,
    /// The name the client shows.
    pub name: String,
    /// The `/`-separated folder path it would be imported under.
    pub project: Option<String>,
    /// The engine it would use, when the client's driver maps to one.
    pub engine: Option<Engine>,
    /// A short description: `user@host:port/database`, or the file.
    pub summary: String,
    /// Whether the client has a password saved for it (blank counts).
    pub has_password: bool,
    /// Whether a saved connection already points at the same place.
    pub already_imported: bool,
    /// Why it cannot be imported, when it cannot.
    pub skipped: Option<String>,
    /// Whether it is skipped only because its engine has no driver yet.
    pub unsupported: bool,
}

/// What an import did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, rename = "ImportResult")]
#[serde(rename_all = "camelCase")]
pub struct Imported {
    /// The profiles created.
    pub imported: Vec<Profile>,
    /// The connections asked for that were not imported, and why.
    pub skipped: Vec<Skipped>,
}

/// A connection that was not imported.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, rename = "ImportSkipped")]
#[serde(rename_all = "camelCase")]
pub struct Skipped {
    /// Its name in the client.
    pub name: String,
    /// Why.
    pub reason: String,
}
