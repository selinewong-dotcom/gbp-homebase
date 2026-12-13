use homebase::{
    graph::{Evaluation, Gas, net_key, swap},
    paper::{HOMES, Paper},
    protocol::Session,
};
use ruint::aliases::U256;
use serde_json::{Value, json};
fn u(n: u64) -> U256 {
    U256::from(n)
}
#[test]
fn graph_invariants() {
    for h in HOMES {
        let p = Paper::new(h, 100);
        let b = &p.book;
        assert_eq!(b.routes.len(), 38);
        for n in 2..=4 {
            assert!(b.routes.iter().any(|r| r.len == n))
        }
        for r in &b.routes {
            assert_eq!(r.edges[0].from, b.home);
            assert_eq!(r.steps().last().unwrap().to, b.home);
            for (i, e) in r.steps().iter().enumerate() {
                assert!(
                    !r.steps()[..i]
                        .iter()
                        .any(|x| x.from == e.from || x.pool == e.pool)
                );
                if i > 0 {
                    assert_eq!(e.from, r.edges[i - 1].to)
                }
            }
        }
    }
}
#[test]
fn precision_and_wide_overflow_path() {
    assert_eq!(swap(u(100), u(1000), u(2000), 3000), Some(u(181)));
    assert_eq!(
        swap(U256::MAX, U256::MAX, U256::MAX, 0),
        Some(U256::MAX / u(2))
    );
    assert_eq!(swap(u(10), u(0), u(1), 100), None);
}
#[test]
fn sequential_floor_and_price_impact() {
    let p = Paper::new("GBPe", 200);
    let b = &p.book;
    let mut rows = vec![Evaluation::default(); b.routes.len()];
    let q = b.rank(u(1_000_000_000), &mut rows)[0];
    let mut amount = u(1_000_000_000);
    for (i, e) in b.routes[q.route].steps().iter().enumerate() {
        let pool = &b.pools[e.pool as usize];
        amount = pool.output(e.from == pool.a, amount).unwrap();
        assert_eq!(q.amounts[i + 1], amount)
    }
    let len = b.routes[q.route].len;
    let large = b.price(q.route, u(10_000_000_000), q.gas).unwrap();
    assert!(amount * u(10) > large.amounts[len]);
    assert!(q.profitable(200, 5200) && !q.profitable(200, 5201));
    assert!(!large.profitable(200, 200));
    assert!(!net_key(u(10), u(10)).0);
    assert!(!net_key(u(0), u(1)).0);
    assert!(rows.windows(2).all(|w| w[0].key >= w[1].key));
}
#[test]
fn base_fee_priority_and_gbp() {
    let gas = Gas {
        base_wei: 1_000_000_000,
        tip_wei: 100_000_000,
        native_gbp_micro: 2_500_000_000,
    };
    assert_eq!(gas.cost(3, 6), Some(u(1_278_750)));
}
#[test]
fn deterministic_session_and_atomic_fills() {
    let mut s = Session::new(Value::Null, 200);
    let mut other = Session::new(Value::Null, 200);
    assert_eq!(s.tick(450)["quotes"], other.tick(450)["quotes"]);
    let a = s.handle(
        r#"{"kind":"trade_size_gbp","seq":2,"trade_size_gbp":"5000.00","home":"VGBP"}"#,
        450,
    );
    let first = &a["quotes"][0];
    assert_eq!(first["input"], 5000.);
    assert_eq!(first["legs"][0]["from"], "VGBP");
    let mut fill = json!({"kind":"fill","id":first["id"],"seq":2,"rawOut":"999999999999999","bps":10,"at":450});
    assert_eq!(s.handle(&fill.to_string(), 450)["kind"], "error");
    assert_eq!(s.publish(450)["quotes"], a["quotes"]);
    fill["rawOut"] = first["rawOut"].clone();
    let res = s.handle(&fill.to_string(), 450);
    assert_eq!(res["filled"]["rawOut"], first["rawOut"]);
    let again = res["quotes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|q| q["id"] == first["id"])
        .unwrap();
    assert!(again["out"].as_f64().unwrap() < first["out"].as_f64().unwrap());
    assert_eq!(s.handle(&fill.to_string(), 5451)["kind"], "error");
    assert_eq!(
        s.handle(r#"{"kind":"trade_size_gbp","trade_size_gbp":0.001}"#, 450)["kind"],
        "error"
    );
    assert_eq!(
        s.handle(
            r#"{"kind":"trade_size_gbp","trade_size_gbp":100,"live":true}"#,
            450
        )["kind"],
        "error"
    );
}

#[test]
fn live_v3_book_reuses_routes_and_updates_reserves_at_one_block() {
    use homebase::cl::{State, Tick, sqrt_at_tick};
    use homebase::live::{LivePool, Snapshot};
    let info = json!({"home":"GBPe","tokens":{"GBPe":{"decimals":6},"USDC":{"decimals":6}}});
    let mut session = Session::new(info, 100);
    let pool = |tick: i32, bps: u16| LivePool {
        id: format!("0x{bps:040x}"),
        a: "GBPe".into(),
        b: "USDC".into(),
        fee_bps: bps,
        state: State {
            tick,
            liquidity: 100000000000000,
            sqrt_price_x96: sqrt_at_tick(tick).unwrap(),
        },
        ticks: vec![
            Tick {
                index: -256,
                net: 0,
            },
            Tick { index: 255, net: 0 },
        ],
    };
    let mut market = Snapshot {
        block: 22,
        block_time: 100,
        eth_at: 100,
        at: 100,
        base_wei: 1000000000,
        tip_wei: 200000000,
        native_gbp_micro: 2400000000,
        pools: vec![pool(99, 1), pool(0, 5)],
    };
    session.install(&market).unwrap();
    let a = session.handle(
        r#"{"kind":"trade_size_gbp","trade_size_gbp":"1000","live":true}"#,
        101,
    );
    let first = &a["quotes"][0];
    assert_eq!(first["block"], "22");
    assert_eq!(first["profitable"], true);
    assert_eq!(first["legs"][0]["rawOutput"], first["legs"][1]["rawAmount"]);
    assert_eq!(first["rawIn"], "1000000000");
    assert_eq!(a["quotes"][1]["profitable"], false);
    assert_eq!(session.tick(5200)["quotes"][0]["profitable"], false);
    market.at = 5300;
    market.block += 1;
    market.pools[0] = pool(0, 1);
    session.install(&market).unwrap();
    let b = session.tick(5301);
    assert_eq!(b["quotes"][0]["block"], "23");
    assert_eq!(b["quotes"][0]["profitable"], false);
}

fn tgbp_pool(tick: i32, fee_bps: u16) -> homebase::live::LivePool {
    use homebase::cl::{State, Tick, sqrt_at_tick};
    homebase::live::LivePool {
        id: format!("0x{fee_bps:040x}"),
        a: "tGBP".into(),
        b: "USDC".into(),
        fee_bps,
        state: State {
            tick,
            sqrt_price_x96: sqrt_at_tick(tick).unwrap(),
            liquidity: 10u128.pow(21),
        },
        ticks: vec![
            Tick {
                index: -274500,
                net: 0,
            },
            Tick {
                index: -273000,
                net: 0,
            },
        ],
    }
}

#[test]
fn public_quotes_keep_source_age_and_never_mutate_pools() {
    use homebase::live::Snapshot;
    let mut session = Session::new(serde_json::Value::Null, 100_000);
    let size = r#"{"kind":"trade_size_gbp","trade_size_gbp":"1000","seq":12,"public":true}"#;
    assert_eq!(session.handle(size, 100_000)["kind"], "fault");
    let mut market = Snapshot {
        block: 22,
        at: 100_000,
        block_time: 90_000,
        eth_at: 98_000,
        base_wei: 1_000_000_000,
        tip_wei: 200_000_000,
        native_gbp_micro: 2_400_000_000,
        pools: vec![tgbp_pool(-273700, 1), tgbp_pool(-273800, 5)],
    };
    session.install(&market).unwrap();
    let p = session.tick(100_100);
    assert_eq!(p["public"], true);
    assert_eq!(p["at"], 100_000);
    assert_eq!(p["block"], "22");
    assert_eq!(p["blockTime"], 90_000);
    assert_eq!(p["ethAt"], 98_000);
    assert_eq!(p["ethGBP"], 2400.);
    assert_eq!(p["tipGwei"], 0.2);
    assert_eq!(p["baseGwei"], 1.);
    assert_eq!(p["routeCount"], 2);
    assert_eq!(p["poolCount"], 2);
    assert_eq!(p["quotes"][0]["rawIn"], "1000000000000000000000");
    assert_eq!(p["quotes"][0]["gasRaw"], "1065600000000000000");
    assert_eq!(
        p["quotes"][0]["legs"][0]["rawOutput"],
        p["quotes"][0]["legs"][1]["rawAmount"]
    );
    assert!((1.27..1.31).contains(&p["peg"].as_f64().unwrap()));
    assert_eq!(
        session.handle(
            r#"{"kind":"fill","seq":12,"id":"0","rawOut":"1","bps":10,"at":100000}"#,
            100_200
        )["kind"],
        "error"
    );
    assert_eq!(
        session.handle(
            r#"{"kind":"trade_size_gbp","trade_size_gbp":"100","live":true,"public":true}"#,
            100_200
        )["kind"],
        "error"
    );
    assert_eq!(session.tick(100_300)["quotes"], p["quotes"]);
    assert_eq!(session.tick(105_001)["kind"], "fault");
    market.at = 106_000;
    market.pools[0].state.liquidity = 0;
    session.install(&market).unwrap();
    let empty = session.tick(106_010);
    assert_eq!(empty["quotes"], json!([]));
    assert_eq!(empty["block"], "22");
    assert_eq!(empty["routeCount"], 2);
    market.at = 121_000;
    session.install(&market).unwrap();
    assert_eq!(session.tick(121_010)["kind"], "fault");
    market.block_time = 121_000;
    market.eth_at = 60_000;
    session.install(&market).unwrap();
    assert_eq!(session.tick(121_010)["kind"], "fault");
    assert_eq!(
        session.handle(
            r#"{"kind":"trade_size_gbp","trade_size_gbp":"100"}"#,
            121_050
        )["kind"],
        "quotes"
    );
}

#[tokio::test]
async fn websocket_markets_are_isolated_and_resize_reads_current_feed() {
    use homebase::{live::Snapshot, protocol::MarketStream};
    use std::sync::Arc;
    use tokio::sync::watch;
    fn snapshot(block: u64) -> Arc<Snapshot> {
        Arc::new(Snapshot {
            block,
            at: 500,
            block_time: 400,
            eth_at: 400,
            base_wei: 1_000_000_000,
            tip_wei: 200_000_000,
            native_gbp_micro: 2_400_000_000,
            pools: vec![tgbp_pool(-273700, 1), tgbp_pool(-273800, 5)],
        })
    }
    let (live, rx) = watch::channel(Some(snapshot(11)));
    let (tx, _) = watch::channel(Ok(snapshot(22)));
    let feed = Arc::new(tx);
    let info = json!({"home":"tGBP","tokens":{"tGBP":{"decimals":18},"USDC":{"decimals":6}}});
    let mut stream = MarketStream::new(info, rx, Some(feed.clone()), 500);
    assert_eq!(stream.hello()["public"], true);
    assert_eq!(feed.receiver_count(), 0);
    let public = r#"{"kind":"trade_size_gbp","trade_size_gbp":"123.45","public":true,"seq":1}"#;
    let configured =
        r#"{"kind":"trade_size_gbp","trade_size_gbp":"123.45","live":true,"home":"tGBP","seq":2}"#;
    let paper = r#"{"kind":"trade_size_gbp","trade_size_gbp":"123.45","home":"GBPe","seq":3}"#;
    assert_eq!(stream.handle(public, 500)["block"], "22");
    assert_eq!(feed.receiver_count(), 1);
    feed.send(Err("RPC offline".into())).unwrap();
    assert_eq!(stream.handle(public, 510)["error"], "RPC offline");
    assert_eq!(stream.tick(520)["kind"], "fault");
    let live_response = stream.handle(configured, 530);
    assert_eq!(feed.receiver_count(), 0);
    assert_eq!(live_response["kind"], "quotes");
    assert_eq!(live_response["quotes"][0]["block"], "11");
    assert!(live_response.get("public").is_none());
    live.send(None).unwrap();
    assert_eq!(stream.handle(configured, 540)["kind"], "fault");
    let _ = feed.send_replace(Ok(snapshot(23)));
    assert_eq!(stream.handle(public, 550)["block"], "23");
    assert_eq!(stream.handle(paper, 560)["quotes"][0]["input"], 123.45);
    assert_eq!(feed.receiver_count(), 0);
    // Tokio's websocket task must be spawnable on the multi-thread runtime.
    tokio::spawn(async move { stream.tick(570) }).await.unwrap();
}
