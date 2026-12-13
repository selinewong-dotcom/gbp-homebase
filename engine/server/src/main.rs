use futures_util::{SinkExt, StreamExt};
use homebase::{
    CADENCE_MS, live,
    protocol::{MarketStream, Updates, now_ms},
};
use serde_json::Value;
use std::{sync::Arc, time::Duration};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::TcpListener,
    sync::watch,
    time::{MissedTickBehavior, interval, timeout},
};
use tokio_tungstenite::{
    accept_hdr_async_with_config,
    tungstenite::{
        Message,
        handshake::server::{ErrorResponse, Request, Response},
        protocol::WebSocketConfig,
    },
};
use tracing::{info, warn};

type Error = Box<dyn std::error::Error + Send + Sync>;
fn handshake(req: &Request, res: Response) -> Result<Response, ErrorResponse> {
    let origin = req.headers().get("origin").and_then(|v| v.to_str().ok());
    let host = req.headers().get("host").and_then(|v| v.to_str().ok());
    if req.uri().path() != "/ws"
        || !matches!(host, Some("localhost:8080" | "127.0.0.1:8080"))
        || !matches!(
            origin,
            None | Some(
                "http://localhost:5173"
                    | "http://127.0.0.1:5173"
                    | "http://localhost:4173"
                    | "http://127.0.0.1:4173"
            )
        )
    {
        let mut err = ErrorResponse::new(Some("Local dashboard only".into()));
        *err.status_mut() = tokio_tungstenite::tungstenite::http::StatusCode::FORBIDDEN;
        return Err(err);
    }
    Ok(res)
}
async fn client<T: AsyncRead + AsyncWrite + Unpin>(
    io: T,
    info: Value,
    updates: Updates,
    public: Option<live::PublicFeed>,
) -> Result<(), Error> {
    let config = WebSocketConfig::default()
        .max_message_size(Some(4096))
        .max_frame_size(Some(4096));
    let mut ws = timeout(
        Duration::from_secs(4),
        accept_hdr_async_with_config(io, handshake, Some(config)),
    )
    .await??;
    let mut session = MarketStream::new(info, updates, public, now_ms());
    ws.send(Message::Text(session.hello().to_string().into()))
        .await?;
    let mut timer = interval(Duration::from_millis(CADENCE_MS));
    timer.set_missed_tick_behavior(MissedTickBehavior::Skip);
    loop {
        let msg = tokio::select! {
          _=timer.tick()=>session.tick(now_ms()),
          incoming=ws.next()=>match incoming{
           Some(Ok(Message::Text(text)))=>session.handle(text.as_str(),now_ms()),
           Some(Ok(Message::Close(_)))|None=>return Ok(()),
           Some(Ok(Message::Ping(_)))=>{ws.flush().await?;continue}
           Some(Err(err))=>return Err(err.into()),
           _=>continue
          }
        };
        timeout(
            Duration::from_secs(2),
            ws.send(Message::Text(msg.to_string().into())),
        )
        .await??;
    }
}

#[tokio::main]
async fn main() -> Result<(), Error> {
    tracing_subscriber::fmt::init();
    let (tx, updates) = watch::channel(None);
    let mut info = Value::Null;
    if let Ok(file) = std::env::var("LIVE_CONFIG")
        && !file.is_empty()
    {
        let src = live::load(&file).await?;
        info = src.info();
        tokio::spawn(async move {
            let mut poll = interval(Duration::from_secs(2));
            poll.set_missed_tick_behavior(MissedTickBehavior::Skip);
            loop {
                poll.tick().await;
                let next = match src.snapshot().await {
                    Ok(s) => Some(Arc::new(s)),
                    Err(_) => {
                        warn!("discarded failed live snapshot");
                        None
                    }
                };
                tx.send_replace(next);
            }
        });
    }
    let public = live::public_feed()
        .map_err(|e| warn!(%e, "public market disabled"))
        .ok();
    let listener = TcpListener::bind("127.0.0.1:8080").await?;
    info!("GBP Homebase ready on ws://localhost:8080/ws");
    loop {
        let (stream, _) = listener.accept().await?;
        stream.set_nodelay(true)?;
        let info = info.clone();
        let updates = updates.clone();
        let public = public.clone();
        tokio::spawn(async move {
            if let Err(e) = client(stream, info, updates, public).await {
                warn!(%e,"connection ended")
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn sends_ranked_book_on_size_change() {
        let (a, b) = tokio::io::duplex(256 * 1024);
        let (_tx, rx) = watch::channel(None);
        let handle = tokio::spawn(client(a, Value::Null, rx, None));
        let (mut browser, _) = tokio_tungstenite::client_async("ws://localhost:8080/ws", b)
            .await
            .unwrap();
        browser
            .send(Message::Text(
                r#"{"kind":"trade_size_gbp","trade_size_gbp":"123.45","seq":77}"#.into(),
            ))
            .await
            .unwrap();
        let packet = timeout(Duration::from_secs(3), async {
            loop {
                let frame = browser.next().await.unwrap().unwrap();
                let obj: Value = serde_json::from_str(frame.to_text().unwrap()).unwrap();
                if obj["seq"] == 77 {
                    return obj;
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(packet["quotes"][0]["input"], 123.45);
        handle.abort();
    }
}
