//! Linked queries: one SQL query across several connections.
//!
//! A linked query tab opens its sources once ([`Service::open_linked`]) and
//! runs any number of queries on them. Runs report the same [`RunEvent`]s
//! as a session's, so results page, sort and copy like any other, plus a
//! [`RunEvent::SourcesRead`] saying what each source was sent. Linked
//! results are never editable: they have no session to write through.

use std::sync::Arc;
use std::time::Instant;

use qs_core::{ConnectionConfig, Engine, Error, Result};
use qs_drivers::{CancellationToken, ExecuteOptions};
pub use qs_federate::Source;
use qs_federate::{Federation, SourceRead as Read};
use serde::Serialize;

use crate::{RunEvent, RunId, Service, ServiceSink};

/// Identifies an open set of linked sources.
pub type LinkedId = u64;

/// One source of an open linked query.
#[derive(Debug, Clone, Serialize, PartialEq, Eq, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct LinkedSourceInfo {
    /// The name the query uses for it.
    pub alias: String,
    /// Its engine.
    pub engine: Engine,
    /// The database it reads.
    pub database: Option<String>,
}

/// An open set of linked sources.
#[derive(Debug, Clone, Serialize, PartialEq, Eq, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct LinkedInfo {
    /// Its id, for runs.
    pub id: LinkedId,
    /// Its sources, in order.
    pub sources: Vec<LinkedSourceInfo>,
}

/// What one run read from one source.
#[derive(Debug, Clone, Serialize, PartialEq, Eq, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct SourceRead {
    /// The source's alias.
    pub alias: String,
    /// Rows it returned.
    pub rows: u64,
    /// The statements it was sent, in order.
    pub statements: Vec<String>,
}

/// A linked query's plan.
#[derive(Debug, Clone, Serialize, PartialEq, Eq, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct LinkedPlan {
    /// The query engine's physical plan, as text.
    pub plan: String,
    /// What each source would be sent (its `rows` are 0: nothing ran).
    pub sources: Vec<SourceRead>,
}

impl From<Read> for SourceRead {
    fn from(read: Read) -> Self {
        SourceRead {
            alias: read.alias,
            rows: read.rows,
            statements: read.statements,
        }
    }
}

/// Whether `alias` can name a source in SQL without quoting: a letter or
/// `_`, then letters, digits and `_`, all lower case.
pub fn valid_alias(alias: &str) -> bool {
    let mut chars = alias.chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_lowercase() || c == '_')
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

/// An alias for a connection named `name`: lower case, with anything but
/// letters and digits as `_`. Never empty.
pub fn alias_for(name: &str) -> String {
    let mut alias: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .collect();
    while alias.contains("__") {
        alias = alias.replace("__", "_");
    }
    let alias = alias.trim_matches('_').to_owned();
    match alias.chars().next() {
        None => "source".to_owned(),
        Some(c) if c.is_ascii_digit() => format!("_{alias}"),
        Some(_) => alias,
    }
}

impl Service {
    /// Connects to every source (read-only) and keeps them open for
    /// linked runs.
    pub async fn open_linked(&self, sources: Vec<Source>) -> Result<LinkedInfo> {
        if sources.is_empty() {
            return Err(Error::config("add at least one source"));
        }
        for source in &sources {
            if !valid_alias(&source.alias) {
                return Err(Error::config(format!(
                    "{:?} cannot name a source: use lower-case letters, digits and _",
                    source.alias
                )));
            }
        }
        let info: Vec<LinkedSourceInfo> = sources
            .iter()
            .map(|s| LinkedSourceInfo {
                alias: s.alias.clone(),
                engine: s.config.engine,
                database: crate::effective_database(&s.config),
            })
            .collect();
        let federation = Federation::open(sources).await?;
        let id = self.id();
        self.state().linked.insert(id, Arc::new(federation));
        Ok(LinkedInfo { id, sources: info })
    }

    /// Closes a linked query's connections. Its results stay readable.
    pub fn close_linked(&self, id: LinkedId) {
        self.state().linked.remove(&id);
    }

    fn linked(&self, id: LinkedId) -> Result<Arc<Federation>> {
        self.state()
            .linked
            .get(&id)
            .cloned()
            .ok_or_else(|| Error::config("the linked query's sources are closed; open them again"))
    }

    /// Starts a linked query in the background and returns its id at once.
    /// `events` receives every [`RunEvent`], ending with `Finished` or
    /// `Failed`.
    pub fn start_linked_run(
        &self,
        id: LinkedId,
        sql: String,
        options: ExecuteOptions,
        events: impl Fn(RunEvent) + Send + Sync + 'static,
    ) -> Result<RunId> {
        let federation = self.linked(id)?;
        let run = self.id();
        let cancel = CancellationToken::new();
        self.state().runs.insert(run, cancel.clone());
        let service = self.clone();
        tokio::spawn(async move {
            service
                .execute_linked(&federation, &sql, options, &cancel, &events)
                .await;
            service.state().runs.remove(&run);
        });
        Ok(run)
    }

    async fn execute_linked(
        &self,
        federation: &Federation,
        sql: &str,
        options: ExecuteOptions,
        cancel: &CancellationToken,
        events: &(impl Fn(RunEvent) + Send + Sync),
    ) {
        let started = Instant::now();
        let mut sink = ServiceSink {
            service: self,
            session: None,
            events,
            index: None,
            current: None,
            last_progress: Instant::now(),
            failed: None,
        };
        let result = federation.run(sql, options, &mut sink, cancel).await;
        if let Some((_, store)) = &sink.current {
            store.finish();
        }
        let (index, failed) = (sink.index, sink.failed.take());
        match failed.map_or(result, Err) {
            Ok(reads) => {
                events(RunEvent::SourcesRead {
                    sources: reads.into_iter().map(SourceRead::from).collect(),
                });
                events(RunEvent::Finished {
                    elapsed: started.elapsed(),
                });
            }
            Err(error) => events(RunEvent::Failed { index, error }),
        }
    }

    /// A linked query's plan, without running it.
    pub async fn explain_linked(&self, id: LinkedId, sql: &str) -> Result<LinkedPlan> {
        let (plan, sources) = self.linked(id)?.explain(sql).await?;
        Ok(LinkedPlan {
            plan,
            sources: sources.into_iter().map(SourceRead::from).collect(),
        })
    }
}

/// The source for a connection: `config` read under `alias`.
pub fn source(alias: impl Into<String>, config: ConnectionConfig) -> Source {
    Source {
        alias: alias.into(),
        config,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aliases_are_plain_sql_names() {
        assert_eq!(alias_for("Prod DB (eu-west)"), "prod_db_eu_west");
        assert_eq!(alias_for("2024 archive"), "_2024_archive");
        assert_eq!(alias_for("——"), "source");
        assert!(valid_alias(&alias_for("Ünïcode name")));
        assert!(valid_alias("crm_2"));
        assert!(!valid_alias("Crm"));
        assert!(!valid_alias("a-b"));
        assert!(!valid_alias(""));
        assert!(!valid_alias("1a"));
    }
}
