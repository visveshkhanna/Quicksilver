//! Linked queries across real databases.

use qs_core::{Column, ConnectionConfig, Engine};
use qs_drivers::{CancellationToken, ExecuteOptions, ResultSink, RowView, Span, StatementOutcome};
use qs_federate::{Federation, Source, SourceRead};

#[derive(Default)]
struct Rows {
    columns: Vec<Column>,
    rows: Vec<Vec<Option<String>>>,
    capped: bool,
}

impl ResultSink for Rows {
    fn statement_started(&mut self, _: usize, _: Span) {}
    fn columns(&mut self, columns: Vec<Column>) {
        self.columns = columns;
    }
    fn row(&mut self, row: &dyn RowView) {
        self.rows.push(
            (0..row.len())
                .map(|i| row.get(i).map(str::to_owned))
                .collect(),
        );
    }
    fn statement_finished(&mut self, outcome: StatementOutcome) {
        self.capped = outcome.capped;
    }
}

fn sqlite(dir: &tempfile::TempDir, name: &str, setup: &str) -> Source {
    let path = dir.path().join(format!("{name}.db"));
    rusqlite::Connection::open(&path)
        .expect("opens")
        .execute_batch(setup)
        .expect("sets up");
    let mut config = ConnectionConfig::new(Engine::Sqlite);
    config.path = Some(path);
    Source {
        alias: name.to_owned(),
        config,
    }
}

async fn run(federation: &Federation, sql: &str) -> (Rows, Vec<SourceRead>) {
    let mut rows = Rows::default();
    let reads = federation
        .run(
            sql,
            ExecuteOptions { row_cap: None },
            &mut rows,
            &CancellationToken::new(),
        )
        .await
        .unwrap_or_else(|e| panic!("{sql}: {e}"));
    (rows, reads)
}

fn read<'a>(reads: &'a [SourceRead], alias: &str) -> &'a SourceRead {
    reads.iter().find(|r| r.alias == alias).expect("source")
}

fn texts(rows: &Rows) -> Vec<String> {
    rows.rows
        .iter()
        .map(|r| {
            r.iter()
                .map(|c| c.clone().unwrap_or_else(|| "NULL".into()))
                .collect::<Vec<_>>()
                .join("|")
        })
        .collect()
}

fn two_sqlites(dir: &tempfile::TempDir) -> Vec<Source> {
    vec![
        sqlite(
            dir,
            "crm",
            "CREATE TABLE accounts (id INTEGER PRIMARY KEY, email TEXT NOT NULL, plan TEXT);
             INSERT INTO accounts VALUES (1, 'ada@example.com', 'pro'), (2, 'bo@example.com', NULL),
                                         (3, 'cy@example.com', 'free');",
        ),
        sqlite(
            dir,
            "app",
            "CREATE TABLE events (account_id INTEGER, kind TEXT, amount DECIMAL(10,2), at DATETIME);
             INSERT INTO events VALUES (1, 'buy', 10.50, '2026-01-02 10:00:00'),
                                       (1, 'buy', 4.25, '2026-01-03 11:00:00'),
                                       (3, 'refund', 1.00, '2026-02-01 09:30:00'),
                                       (9, 'buy', 7.00, NULL);",
        ),
    ]
}

#[tokio::test(flavor = "multi_thread")]
async fn joins_and_aggregates_across_two_databases() {
    let dir = tempfile::tempdir().expect("temp dir");
    let federation = Federation::open(two_sqlites(&dir)).await.expect("opens");
    let (rows, _) = run(
        &federation,
        "SELECT a.email, count(*) AS n, sum(e.amount) AS total
           FROM crm.main.accounts a JOIN app.main.events e ON e.account_id = a.id
          GROUP BY a.email ORDER BY a.email",
    )
    .await;
    assert_eq!(
        texts(&rows),
        ["ada@example.com|2|14.75", "cy@example.com|1|1.00"]
    );
    assert_eq!(rows.columns[1].type_tag, qs_core::TypeTag::Integer);
    assert_eq!(rows.columns[2].type_tag, qs_core::TypeTag::Decimal);
}

#[tokio::test(flavor = "multi_thread")]
async fn pushes_columns_filters_and_limits_down() {
    let dir = tempfile::tempdir().expect("temp dir");
    let federation = Federation::open(two_sqlites(&dir)).await.expect("opens");
    let (rows, reads) = run(
        &federation,
        "SELECT kind FROM app.main.events WHERE account_id = 1 AND amount > 5 LIMIT 5",
    )
    .await;
    assert_eq!(texts(&rows), ["buy"]);
    let app = read(&reads, "app");
    let scan = app.statements.last().expect("a scan");
    assert!(scan.contains("\"account_id\" = 1"), "{scan}");
    assert!(scan.contains("\"amount\" > 5"), "{scan}");
    assert!(!scan.contains("\"at\""), "only needed columns: {scan}");
    assert_eq!(app.rows, 1, "the source filtered the rows");

    // Text comparisons other than equality stay here (collations differ).
    let (_, reads) = run(
        &federation,
        "SELECT email FROM crm.main.accounts WHERE email > 'b'",
    )
    .await;
    assert!(!read(&reads, "crm").statements[0].contains("WHERE"));
    assert!(
        read(&reads, "app").statements.is_empty(),
        "each run counts its own"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn stops_at_the_row_cap_and_says_so() {
    let dir = tempfile::tempdir().expect("temp dir");
    let federation = Federation::open(two_sqlites(&dir)).await.expect("opens");
    let mut rows = Rows::default();
    federation
        .run(
            "SELECT * FROM app.main.events, crm.main.accounts",
            ExecuteOptions { row_cap: Some(5) },
            &mut rows,
            &CancellationToken::new(),
        )
        .await
        .expect("runs");
    assert_eq!(rows.rows.len(), 5);
    assert!(rows.capped);
}

#[tokio::test(flavor = "multi_thread")]
async fn counts_nulls_and_timestamps() {
    let dir = tempfile::tempdir().expect("temp dir");
    let federation = Federation::open(two_sqlites(&dir)).await.expect("opens");
    let (rows, _) = run(&federation, "SELECT count(*) FROM app.main.events").await;
    assert_eq!(texts(&rows), ["4"]);
    let (rows, _) = run(
        &federation,
        "SELECT max(at), count(plan) FROM app.main.events, crm.main.accounts WHERE id = 1",
    )
    .await;
    assert_eq!(texts(&rows), ["2026-02-01 09:30:00|4"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn names_what_is_wrong() {
    let dir = tempfile::tempdir().expect("temp dir");
    let federation = Federation::open(two_sqlites(&dir)).await.expect("opens");
    let mut rows = Rows::default();
    let error = federation
        .run(
            "SELECT * FROM crm.main.nope",
            ExecuteOptions { row_cap: None },
            &mut rows,
            &CancellationToken::new(),
        )
        .await
        .expect_err("no such table");
    assert!(error.to_string().contains("nope"), "{error}");
    let error = federation
        .run(
            "DELETE FROM crm.main.accounts",
            ExecuteOptions { row_cap: None },
            &mut rows,
            &CancellationToken::new(),
        )
        .await
        .expect_err("read only");
    assert!(error.to_string().contains("DML"), "{error}");
    for sql in [
        "CREATE VIEW v AS SELECT 1",
        "SET datafusion.execution.batch_size = 1",
        "INSERT INTO crm.main.accounts VALUES (4, 'x', NULL)",
    ] {
        federation
            .run(
                sql,
                ExecuteOptions { row_cap: None },
                &mut rows,
                &CancellationToken::new(),
            )
            .await
            .expect_err(sql);
    }
}

/// The dev Postgres (`dev/compose.yaml`) joined with SQLite.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the development Postgres"]
async fn postgres_with_sqlite() {
    let url = std::env::var("QS_TEST_POSTGRES_URL").unwrap_or_else(|_| {
        "postgresql://quicksilver:quicksilver@127.0.0.1:15432/quicksilver_dev".into()
    });
    let dir = tempfile::tempdir().expect("temp dir");
    let notes = sqlite(
        &dir,
        "notes",
        "CREATE TABLE flags (account_id INTEGER, flag TEXT);
         INSERT INTO flags VALUES (1, 'vip'), (2, 'churn-risk');",
    );
    let pg = Source {
        alias: "prod".into(),
        config: ConnectionConfig::from_url(&url).expect("url"),
    };
    let federation = Federation::open(vec![pg, notes]).await.expect("opens");
    let (rows, reads) = run(
        &federation,
        "SELECT a.id, a.email, a.created_at, f.flag, sum(o.total) AS spent
           FROM prod.sales.accounts a
           JOIN notes.main.flags f ON f.account_id = a.id
           LEFT JOIN prod.sales.orders o ON o.account_id = a.id AND o.status = 'paid'
          GROUP BY a.id, a.email, a.created_at, f.flag ORDER BY a.id",
    )
    .await;
    for row in texts(&rows) {
        eprintln!("{row}");
    }
    assert_eq!(rows.rows.len(), 2);
    // numeric(12,2) sums stay exact decimals, never binary floats.
    let spent = rows.rows[1][4].as_deref().expect("a total");
    assert!(
        spent.split_once('.').is_some_and(|(_, f)| f.len() == 2),
        "{spent}"
    );
    let sent = &read(&reads, "prod").statements;
    assert!(
        sent.iter().any(|s| s.contains("\"status\" = 'paid'")),
        "{sent:?}"
    );
}
