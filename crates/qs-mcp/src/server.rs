//! Serving the agents over MCP's Streamable HTTP transport, on loopback
//! only, behind a bearer token.

use std::net::SocketAddr;
use std::sync::Arc;

use axum::extract::Request;
use axum::http::{StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation,
    ListToolsResult, PaginatedRequestParams, ServerCapabilities, ServerConfig, Tool,
    ToolAnnotations,
};
use rmcp::service::RequestContext;
use rmcp::transport::streamable_http_server::session::local::LocalSessionManager;
use rmcp::transport::streamable_http_server::{StreamableHttpServerConfig, StreamableHttpService};
use rmcp::{ErrorData, RoleServer, ServerHandler};
use serde_json::{Map, json};
use tokio_util::sync::CancellationToken;

use crate::{Agents, Caller, TOOLS, now_ms};

/// The header the router sets from a `/c/<id>/mcp` URL.
const CLIENT_HEADER: &str = "x-quicksilver-client";

/// What clients are told about Quicksilver when they connect.
const INSTRUCTIONS: &str = "Quicksilver is the user's database client. Use it to look at their databases: list_connections first (it gives each connection's name, engine, host, port, user and database; any of name, host, `host:port` or `user@host` names a connection), then search_tables and describe_table to find your way, and run_query to read (it is read-only). The user sees every query you run, live, in Quicksilver; use show_in_app to open something for them to look at. Changes go through propose_write, which the user approves or declines.";

/// The MCP handler: tool calls go to [`Agents`].
#[derive(Clone)]
struct Handler {
    agents: Arc<Agents>,
}

fn tool(spec: &crate::ToolSpec) -> Tool {
    let (properties, required) = (spec.params)();
    let mut schema = Map::new();
    schema.insert("type".into(), json!("object"));
    schema.insert("properties".into(), properties);
    if !required.is_empty() {
        schema.insert("required".into(), json!(required));
    }
    schema.insert("additionalProperties".into(), json!(false));
    let mut tool = Tool::new(spec.name, spec.description, Arc::new(schema));
    tool.title = Some(spec.title.to_owned());
    tool.annotations = Some(
        ToolAnnotations::new()
            .read_only(spec.read_only)
            .destructive(spec.name == "propose_write")
            .open_world(false),
    );
    tool
}

/// Who is calling, from the request's URL and the client's own description.
fn caller(context: &RequestContext<RoleServer>) -> Caller {
    let info = context.client_info();
    let id = context
        .extensions
        .get::<axum::http::request::Parts>()
        .and_then(|parts| parts.headers.get(CLIENT_HEADER))
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    Caller {
        id,
        name: info
            .as_ref()
            .map(|i| i.title.clone().unwrap_or_else(|| i.name.clone())),
        version: info.as_ref().map(|i| i.version.clone()),
    }
}

impl ServerHandler for Handler {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new(
                "quicksilver",
                env!("CARGO_PKG_VERSION"),
            ))
            .with_instructions(INSTRUCTIONS)
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        self.agents.saw(&caller(&context), None, now_ms());
        let rules = self.agents.rules();
        Ok(ListToolsResult::with_all_items(
            TOOLS
                .iter()
                .filter(|t| rules.allows(t.rule))
                .map(tool)
                .collect(),
        ))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let agent = self
            .agents
            .saw(&caller(&context), Some(&request.name), now_ms());
        let args = request.arguments.unwrap_or_default();
        tracing::info!(agent = %agent, tool = %request.name, "an agent called a tool");
        let result = match self.agents.call(&request.name, args, &agent).await {
            Ok(value) => {
                let text = serde_json::to_string_pretty(&value).unwrap_or_default();
                let mut result = CallToolResult::success(vec![ContentBlock::text(text)]);
                if value.is_object() {
                    result.structured_content = Some(value);
                }
                result
            }
            // A refusal or a database error is the tool's answer, for the
            // agent to read and act on, not a protocol failure.
            Err(err) => CallToolResult::error(vec![ContentBlock::text(err.to_string())]),
        };
        Ok(result.into())
    }
}

/// A running server.
pub struct Running {
    /// Where it listens.
    pub address: SocketAddr,
    stop: CancellationToken,
}

impl Running {
    /// Stops it.
    pub fn stop(&self) {
        self.stop.cancel();
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}

/// Serves `agents` at `http://127.0.0.1:<port>/mcp` (any free port when
/// `port` is 0) to requests carrying `Authorization: Bearer <token>`. Each
/// client Quicksilver sets up gets a URL of its own, `/c/<id>/mcp`, so the
/// app knows exactly which agent is calling.
pub async fn serve(agents: Arc<Agents>, port: u16, token: String) -> std::io::Result<Running> {
    let stop = CancellationToken::new();
    let config = StreamableHttpServerConfig::default()
        .with_json_response(true)
        .with_cancellation_token(stop.clone());
    let service: StreamableHttpService<Handler, LocalSessionManager> = StreamableHttpService::new(
        move || {
            Ok(Handler {
                agents: agents.clone(),
            })
        },
        Default::default(),
        config,
    );
    let token: Arc<str> = Arc::from(token);
    let router = axum::Router::new()
        .nest_service("/mcp", service)
        .layer(middleware::from_fn(move |request: Request, next: Next| {
            let token = token.clone();
            async move { authorize(&token, request, next).await }
        }));
    // Before routing, so `/c/<id>/mcp` reaches the `/mcp` route.
    let app = tower::Layer::layer(&middleware::from_fn(client_url), router);
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    let address = listener.local_addr()?;
    let shutdown = stop.clone();
    tokio::spawn(async move {
        let served = axum::serve(
            listener,
            axum::ServiceExt::<Request>::into_make_service(app),
        )
        .with_graceful_shutdown(async move { shutdown.cancelled_owned().await })
        .await;
        if let Err(err) = served {
            tracing::warn!("the MCP server stopped: {err}");
        }
    });
    tracing::info!("the MCP server listens on {address}");
    Ok(Running { address, stop })
}

/// Serves `/c/<id>/mcp` as `/mcp`, saying which client it is in a header
/// (any such header the client sent is dropped first).
async fn client_url(mut request: Request, next: Next) -> Response {
    request.headers_mut().remove(CLIENT_HEADER);
    let path = request.uri().path().to_owned();
    if let Some(rest) = path.strip_prefix("/c/")
        && let Some((id, tail)) = rest.split_once('/')
        && (tail == "mcp" || tail.starts_with("mcp/"))
    {
        let id = crate::slug(id);
        let query = request
            .uri()
            .query()
            .map(|q| format!("?{q}"))
            .unwrap_or_default();
        if let Ok(uri) = format!("/{tail}{query}").parse() {
            *request.uri_mut() = uri;
            if let Ok(value) = id.parse() {
                request.headers_mut().insert(CLIENT_HEADER, value);
            }
        }
    }
    next.run(request).await
}

/// Lets a request through only with the right token.
async fn authorize(token: &str, request: Request, next: Next) -> Response {
    let given = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "));
    if given.is_some_and(|g| constant_time_eq(g.as_bytes(), token.as_bytes())) {
        next.run(request).await
    } else {
        (
            StatusCode::UNAUTHORIZED,
            [(header::WWW_AUTHENTICATE, "Bearer")],
            "Quicksilver needs its MCP token: copy the setup from Quicksilver (AI agents).",
        )
            .into_response()
    }
}

/// Compares without stopping at the first difference.
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}
