//! Read-only Uniswap V3 ingestion. Contract calls within a snapshot share
//! an EIP-1898 block hash. On partial failure, discard the whole snapshot.
use crate::cl::{State, Tick, sqrt_at_tick};
use reqwest::Client;
use ruint::aliases::U256;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

type Check<T> = Result<T, String>;
const LIMIT: i32 = 887272;
pub(crate) const PUBLIC_RPC: &str = "https://ethereum-rpc.publicnode.com";
pub(crate) const PUBLIC_CONFIG: &str = include_str!("../../public.ethereum.json");

#[derive(Serialize, Deserialize)]
struct Token {
    address: String,
    decimals: u8,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Config {
    chain_id: u64,
    home: String,
    router: String,
    factory: String,
    native_gbp_url: String,
    tokens: BTreeMap<String, Token>,
    // Fee in millionths, as used by the V3 factory.
    pairs: Vec<(String, String, u32)>,
}

pub struct Source {
    client: Client,
    rpc: String,
    config: Config,
    ids: Vec<String>,
    public: bool,
}
pub struct Snapshot {
    pub block: u64,
    pub block_time: u64,
    pub eth_at: u64,
    pub at: u64,
    pub base_wei: u128,
    pub tip_wei: u128,
    pub native_gbp_micro: u128,
    pub pools: Vec<LivePool>,
}
pub struct LivePool {
    pub id: String,
    pub a: String,
    pub b: String,
    pub fee_bps: u16,
    pub state: State,
    pub ticks: Vec<Tick>,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn spacing(fee: u32) -> Check<i32> {
    match fee {
        100 => Ok(1),
        500 => Ok(10),
        3000 => Ok(60),
        10000 => Ok(200),
        _ => Err("unsupported V3 fee".into()),
    }
}
fn validate(cfg: &mut Config) -> Check<()> {
    if cfg.chain_id == 0
        || cfg.chain_id > 9_007_199_254_740_991
        || !matches!(cfg.home.as_str(), "GBPe" | "VGBP" | "tGBP")
        || !cfg.tokens.contains_key(&cfg.home)
        || !(2..=32).contains(&cfg.pairs.len())
        || cfg.tokens.len() > 32
    {
        return Err("invalid chain, pool count or GBP token".into());
    }
    for (symbol, token) in &cfg.tokens {
        if !(1..=16).contains(&symbol.len())
            || !symbol.bytes().all(|c| c.is_ascii_alphanumeric())
            || !(2..=18).contains(&token.decimals)
        {
            return Err("invalid token metadata".into());
        }
    }
    let mut seen = HashSet::new();
    for a in [&mut cfg.router, &mut cfg.factory]
        .into_iter()
        .chain(cfg.tokens.values_mut().map(|t| &mut t.address))
    {
        a.make_ascii_lowercase();
        if a.len() != 42
            || !a.starts_with("0x")
            || !a[2..].bytes().all(|b| b.is_ascii_hexdigit())
            || a[2..].bytes().all(|b| b == b'0')
            || !seen.insert(a.clone())
        {
            return Err("invalid or duplicate contract address".into());
        }
    }
    for (a, b, fee) in &mut cfg.pairs {
        spacing(*fee)?;
        if a == b || !cfg.tokens.contains_key(a) || !cfg.tokens.contains_key(b) {
            return Err("invalid V3 pair".into());
        }
        if cfg.tokens[a].address > cfg.tokens[b].address {
            std::mem::swap(a, b);
        }
    }
    Ok(())
}

// Decode quantities and signed ABI words without truncation.
fn hex(v: &Value) -> Check<&str> {
    v.as_str()
        .and_then(|s| s.strip_prefix("0x"))
        .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or_else(|| "bad RPC hex".into())
}
fn quantity(v: &Value) -> Check<u128> {
    u128::from_str_radix(hex(v)?, 16).map_err(|_| "bad RPC quantity".into())
}
fn word(v: &Value, index: usize) -> Check<&str> {
    let s = hex(v)?;
    if !s.len().is_multiple_of(64) {
        return Err("partial ABI word".into());
    }
    s.get(index * 64..index * 64 + 64)
        .ok_or_else(|| "missing ABI word".into())
}
fn uint(v: &Value, index: usize) -> Check<u128> {
    u128::from_str_radix(word(v, index)?, 16).map_err(|_| "bad uint128".into())
}
fn signed(v: &Value, index: usize) -> Check<i128> {
    let s = word(v, index)?;
    let n = u128::from_str_radix(&s[32..], 16).map_err(|_| "bad int128")? as i128;
    if !s[..32]
        .bytes()
        .all(|b| b.to_ascii_lowercase() == if n < 0 { b'f' } else { b'0' })
    {
        return Err("bad ABI sign extension".into());
    }
    Ok(n)
}
fn addr(v: &Value) -> Check<String> {
    let s = word(v, 0)?;
    if s[..24].bytes().any(|b| b != b'0') || s[24..].bytes().all(|b| b == b'0') {
        return Err("pool or contract missing".into());
    }
    Ok(format!("0x{}", s[24..].to_ascii_lowercase()))
}
fn signed_arg(n: i32) -> String {
    format!(
        "{:0>32}{:032x}",
        if n < 0 {
            "ffffffffffffffffffffffffffffffff"
        } else {
            ""
        },
        n as i128
    )
}
fn rate(v: &Value, at: u64) -> Check<(u128, u64)> {
    let timestamp = chrono::DateTime::parse_from_rfc3339(
        v["timestamp"].as_str().ok_or("missing gas timestamp")?,
    )
    .map_err(|_| "malformed gas timestamp")?
    .timestamp_millis();
    let age = i128::from(at) - i128::from(timestamp);
    if !(-5000..=60000).contains(&age) {
        return Err("stale native GBP rate".into());
    }
    let num = v["gbp"].to_string();
    let n = v["gbp"].as_str().unwrap_or(&num);
    let (whole, frac) = n.split_once('.').unwrap_or((n, ""));
    if whole.is_empty()
        || frac.len() > 6
        || !whole
            .bytes()
            .chain(frac.bytes())
            .all(|b| b.is_ascii_digit())
    {
        return Err("invalid native GBP rate".into());
    }
    let price = format!("{whole}{frac:0<6}")
        .parse::<u128>()
        .ok()
        .filter(|&x| x > 0 && x <= 1_000_000_000_000_000)
        .ok_or("out-of-range native GBP rate")?;
    Ok((
        price,
        timestamp.try_into().map_err(|_| "invalid gas timestamp")?,
    ))
}

fn unpack(response: Value, len: usize) -> Check<Vec<Value>> {
    let mut results = vec![Value::Null; len];
    let Value::Array(rows) = response else {
        return Err("RPC requires batch support".into());
    };
    if rows.len() != len {
        return Err("partial RPC batch".into());
    }
    for mut row in rows {
        let i = row["id"].as_u64().ok_or("missing RPC ID")? as usize;
        if i >= len
            || !results[i].is_null()
            || row["result"].is_null()
            || row.get("error").is_some()
        {
            return Err("RPC batch failed or returned duplicate IDs".into());
        }
        results[i] = row["result"].take();
    }
    Ok(results)
}

struct Head {
    block: u64,
    pin: Value,
    base_wei: u128,
    tip_wei: u128,
    block_time: u64,
}

fn checked_head(rows: &[Value], chain_id: u64, at: u64) -> Check<Head> {
    let [chain, block, priority] = rows else {
        return Err("incomplete head".into());
    };
    let number = u64::try_from(quantity(&block["number"])?).map_err(|_| "invalid block")?;
    let hash = hex(&block["hash"])?;
    let block_time = u64::try_from(quantity(&block["timestamp"])?)
        .ok()
        .and_then(|secs| secs.checked_mul(1000))
        .ok_or("invalid block timestamp")?;
    if quantity(chain)? != u128::from(chain_id)
        || number == 0
        || hash.len() != 64
        || hash.bytes().all(|b| b == b'0')
        || at.saturating_sub(block_time) > 30_000
        || block_time.saturating_sub(at) > 5_000
    {
        return Err("wrong network or stale block".into());
    }
    let base_wei = quantity(&block["baseFeePerGas"])?;
    let tip_wei = quantity(priority)?;
    if base_wei == 0
        || base_wei
            .checked_add(tip_wei)
            .is_none_or(|v| v > u64::MAX as u128)
    {
        return Err("invalid gas price".into());
    }
    Ok(Head {
        block: number,
        pin: json!({"blockHash":block["hash"],"requireCanonical":true}),
        base_wei,
        tip_wei,
        block_time,
    })
}

pub async fn load(file: &str) -> Check<Source> {
    let config: Config =
        serde_json::from_slice(&std::fs::read(file).map_err(|_| "cannot read live config")?)
            .map_err(|_| "invalid live config JSON")?;
    let rpc = std::env::var("RPC_URL").map_err(|_| "missing RPC_URL")?;
    let mut source = Source::new(config, rpc, false)?;
    source.verify().await?;
    Ok(source)
}

impl Source {
    fn new(mut config: Config, rpc: String, public: bool) -> Check<Self> {
        validate(&mut config)?;
        Ok(Self {
            client: Client::builder()
                .user_agent("GBP-Homebase/2.2")
                .timeout(Duration::from_secs(4))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|_| "HTTP client failed")?,
            rpc,
            config,
            public,
            ids: Vec::new(),
        })
    }

    async fn verify(&mut self) -> Check<()> {
        let pin = self.head().await?.pin;
        self.ids = self.identities(&pin).await?;
        Ok(())
    }

    pub fn info(&self) -> Value {
        let c = &self.config;
        json!({"chainId":c.chain_id,"home":c.home,"router":c.router,"tokens":c.tokens})
    }

    async fn rpc(&self, requests: Vec<(&str, Value)>) -> Check<Vec<Value>> {
        let mut results = Vec::with_capacity(requests.len());
        for chunk in requests.chunks(64) {
            let calls=chunk.iter().enumerate().map(|(id,(method,params))|json!({"id":id,"jsonrpc":"2.0","method":method,"params":params})).collect::<Vec<_>>();
            let data = self
                .client
                .post(&self.rpc)
                .json(&calls)
                .send()
                .await
                .and_then(|r| r.error_for_status())
                .map_err(|_| "RPC unavailable")?
                .json()
                .await
                .map_err(|_| "invalid RPC JSON")?;
            results.extend(unpack(data, chunk.len())?);
        }
        Ok(results)
    }
    async fn head(&self) -> Check<Head> {
        let rows = self
            .rpc(vec![
                ("eth_chainId", json!([])),
                ("eth_getBlockByNumber", json!(["latest", false])),
                ("eth_maxPriorityFeePerGas", json!([])),
            ])
            .await?;
        checked_head(&rows, self.config.chain_id, now())
    }
    async fn calls(&self, pin: &Value, calls: Vec<(&str, String)>) -> Check<Vec<Value>> {
        self.rpc(
            calls
                .into_iter()
                .map(|(to, data)| ("eth_call", json!([{"to":to,"data":data},pin])))
                .collect(),
        )
        .await
    }
    async fn identities(&self, pin: &Value) -> Check<Vec<String>> {
        let c = &self.config;
        // factory(), decimals(), getPool(address,address,uint24)
        let mut calls = vec![(c.router.as_str(), "0xc45a0155".into())];
        calls.extend(
            c.tokens
                .values()
                .map(|t| (t.address.as_str(), "0x313ce567".into())),
        );
        for (a, b, f) in &c.pairs {
            calls.push((
                &c.factory,
                format!(
                    "0x1698ee82{:0>64}{:0>64}{f:064x}",
                    &c.tokens[a].address[2..],
                    &c.tokens[b].address[2..]
                ),
            ));
        }
        let rows = self.calls(pin, calls).await?;
        if addr(&rows[0])? != c.factory {
            return Err("router factory mismatch".into());
        }
        for (row, token) in rows[1..].iter().zip(c.tokens.values()) {
            if uint(row, 0)? != u128::from(token.decimals) {
                return Err("token decimal mismatch".into());
            }
        }
        let ids = rows[1 + c.tokens.len()..]
            .iter()
            .map(addr)
            .collect::<Check<Vec<_>>>()?;
        if ids.iter().collect::<HashSet<_>>().len() != ids.len() {
            return Err("duplicate live pool".into());
        }
        // token0(), token1(), fee(), tickSpacing(), factory()
        let calls = ids
            .iter()
            .flat_map(|id| {
                [
                    "0x0dfe1681",
                    "0xd21220a7",
                    "0xddca3f43",
                    "0xd0c93a7c",
                    "0xc45a0155",
                ]
                .map(|data| (id.as_str(), data.to_owned()))
            })
            .collect();
        for (rows, (a, b, f)) in self
            .calls(pin, calls)
            .await?
            .as_chunks::<5>()
            .0
            .iter()
            .zip(&c.pairs)
        {
            if addr(&rows[0])? != c.tokens[a].address
                || addr(&rows[1])? != c.tokens[b].address
                || uint(&rows[2], 0)? != u128::from(*f)
                || signed(&rows[3], 0)? != i128::from(spacing(*f)?)
                || addr(&rows[4])? != c.factory
            {
                return Err("unexpected pool metadata".into());
            }
        }
        Ok(ids)
    }

    pub async fn snapshot(&self) -> Check<Snapshot> {
        tokio::time::timeout(Duration::from_secs(5), self.fetch())
            .await
            .map_err(|_| "stale V3 snapshot")?
    }
    async fn fetch(&self) -> Check<Snapshot> {
        let at = now();
        let native = async {
            self.client
                .get(&self.config.native_gbp_url)
                .send()
                .await
                .and_then(|r| r.error_for_status())
                .map_err(|_| "gas feed unavailable".to_string())?
                .json::<Value>()
                .await
                .map_err(|_| "malformed gas feed".to_string())
        };
        let (
            Head {
                block,
                pin,
                base_wei,
                tip_wei,
                block_time,
            },
            rate_json,
        ) = tokio::try_join!(self.head(), native)?;
        let price = if self.public {
            // Use the exchange trade time. An HTTP response time cannot establish freshness.
            json!({"gbp":rate_json["price"], "timestamp":rate_json["time"]})
        } else {
            rate_json
        };
        let (native_gbp_micro, eth_at) = rate(&price, now())?;
        // slot0(), liquidity()
        let data = self
            .calls(
                &pin,
                self.ids
                    .iter()
                    .flat_map(|id| {
                        ["0x3850c7bd", "0x1a686502"]
                            .map(|selector| (id.as_str(), selector.to_owned()))
                    })
                    .collect(),
            )
            .await?;
        let mut pools = Vec::with_capacity(self.ids.len());
        let mut masks = Vec::new();
        let mut words = Vec::new();
        for (i, rows) in data.as_chunks::<2>().0.iter().enumerate() {
            let (a, b, fee) = &self.config.pairs[i];
            let step = spacing(*fee)?;
            let tick = i32::try_from(signed(&rows[0], 1)?).map_err(|_| "invalid V3 tick")?;
            let sqrt_price_x96 =
                U256::from_str_radix(word(&rows[0], 0)?, 16).map_err(|_| "invalid price")?;
            let liquidity = uint(&rows[1], 0)?;
            // On a leftward crossing slot0.tick may be one below the exact boundary.
            if !(-LIMIT..LIMIT).contains(&tick)
                || sqrt_price_x96 < sqrt_at_tick(tick).ok_or("tick out of range")?
                || sqrt_price_x96 > sqrt_at_tick(tick + 1).ok_or("tick out of range")?
                || uint(&rows[0], 6)? != 1
            {
                return Err("invalid or locked V3 pool".into());
            }
            let active = tick.div_euclid(step * 256);
            for pos in active - 1..=active + 1 {
                // tickBitmap(int16)
                masks.push((
                    self.ids[i].as_str(),
                    format!("0x5339c296{}", signed_arg(pos)),
                ));
                words.push((i, pos, step));
            }
            pools.push(LivePool {
                id: self.ids[i].clone(),
                a: a.clone(),
                b: b.clone(),
                fee_bps: (fee / 100) as u16,
                state: State {
                    tick,
                    sqrt_price_x96,
                    liquidity,
                },
                ticks: Vec::new(),
            });
        }
        let mut tick_calls = Vec::new();
        let mut indices = Vec::new();
        for (mask, (i, pos, step)) in self.calls(&pin, masks).await?.iter().zip(words) {
            let bits = U256::from_str_radix(word(mask, 0)?, 16).map_err(|_| "invalid bitmap")?;
            for bit in 0..256 {
                if bits.bit(bit) {
                    let index = (pos * 256 + bit as i32) * step;
                    if index.abs() > LIMIT {
                        return Err("invalid bitmap range".into());
                    }
                    // ticks(int24)
                    tick_calls.push((
                        self.ids[i].as_str(),
                        format!("0xf30dba93{}", signed_arg(index)),
                    ));
                    indices.push((i, index));
                }
            }
        }
        for (row, (i, index)) in self.calls(&pin, tick_calls).await?.iter().zip(indices) {
            let net = signed(row, 1)?;
            let gross = uint(row, 0)?;
            if uint(row, 7)? != 1 || gross == 0 || net.unsigned_abs() > gross {
                return Err("invalid initialized tick".into());
            }
            pools[i].ticks.push(Tick { index, net });
        }
        for pool in &mut pools {
            add_bounds(
                &mut pool.ticks,
                pool.state.tick,
                spacing(u32::from(pool.fee_bps) * 100)?,
            );
        }
        if now().saturating_sub(eth_at) > 60_000 || now().saturating_sub(block_time) > 30_000 {
            return Err("stale market inputs".into());
        }
        Ok(Snapshot {
            block,
            block_time,
            eth_at,
            at,
            base_wei,
            tip_wei,
            native_gbp_micro,
            pools,
        })
    }
}

pub type PublicUpdate = Result<std::sync::Arc<Snapshot>, String>;
pub type PublicFeed = std::sync::Arc<tokio::sync::watch::Sender<PublicUpdate>>;

/// One poller for all public clients. There is no network activity when
/// starting the server or running local simulations without subscribers.
pub fn public_feed() -> Check<PublicFeed> {
    use tokio::time::{MissedTickBehavior, interval};
    let config = serde_json::from_str(PUBLIC_CONFIG).map_err(|_| "invalid public config")?;
    let mut source = Source::new(config, PUBLIC_RPC.to_owned(), true)?;
    let waiting = || Err("Waiting for a verified Ethereum snapshot".to_owned());
    let (feed, _) = tokio::sync::watch::channel(waiting());
    let feed = std::sync::Arc::new(feed);
    let tx = std::sync::Arc::downgrade(&feed);
    tokio::spawn(async move {
        // Check for new subscribers at dashboard cadence without polling
        // the RPC more than once every four seconds, even across reconnects.
        let mut poll = interval(Duration::from_millis(crate::CADENCE_MS));
        let mut next_poll = tokio::time::Instant::now();
        poll.set_missed_tick_behavior(MissedTickBehavior::Skip);
        loop {
            poll.tick().await;
            let Some(tx) = tx.upgrade() else { break };
            if tokio::time::Instant::now() < next_poll {
                continue;
            }
            if tx.receiver_count() == 0 {
                if tx.borrow().is_ok() {
                    let _ = tx.send_replace(waiting());
                }
                continue;
            }
            next_poll = tokio::time::Instant::now() + Duration::from_secs(4);
            let next = tokio::time::timeout(Duration::from_secs(5), async {
                if source.ids.is_empty() {
                    source.verify().await?;
                }
                source.fetch().await.map(std::sync::Arc::new)
            })
            .await
            .unwrap_or_else(|_| Err("Ethereum snapshot timed out".to_owned()));
            let _ = tx.send_replace(next);
        }
    });
    Ok(feed)
}

// Include endpoints of our three-word read window. The swap function refuses
// any remaining input past these bounds rather than assuming missing liquidity.
fn add_bounds(ticks: &mut Vec<Tick>, tick: i32, step: i32) {
    let active = tick.div_euclid(256 * step);
    let lo = ((active - 1) * 256 * step).max(-LIMIT);
    let hi = (((active + 2) * 256 - 1) * step).min(LIMIT);
    if ticks.first().is_none_or(|t| t.index != lo) {
        ticks.insert(0, Tick { index: lo, net: 0 });
    }
    if ticks.last().is_none_or(|t| t.index != hi) {
        ticks.push(Tick { index: hi, net: 0 });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn embedded_read_only_market_validates_without_network() {
        let mut config: Config = serde_json::from_str(PUBLIC_CONFIG).unwrap();
        validate(&mut config).unwrap();
        assert_eq!(config.chain_id, 1);
        assert_eq!(config.home, "tGBP");
        assert_eq!(config.tokens["tGBP"].decimals, 18);
        assert_eq!(config.tokens["USDC"].decimals, 6);
        assert_eq!(
            config.pairs,
            vec![
                ("tGBP".to_string(), "USDC".to_string(), 100),
                ("tGBP".to_string(), "USDC".to_string(), 500),
            ]
        );
    }
    #[test]
    fn config_canonicalizes_token_order_and_rejects_unsupported_fees() {
        let address = |n: u64| format!("0x{n:040x}");
        let mut cfg:Config=serde_json::from_value(json!({
            "chainId":31337, "home":"GBPe", "router":address(1), "factory":address(2),
            "nativeGbpUrl":"http://localhost/price",
            "tokens":{"GBPe":{"address":address(4),"decimals":6},"USDC":{"address":address(3),"decimals":6}},
            "pairs":[["GBPe","USDC",100],["USDC","GBPe",500]]
        })).unwrap();
        validate(&mut cfg).unwrap();
        assert_eq!(cfg.pairs[0].0, "USDC");
        cfg.pairs[0].2 = 1;
        assert!(validate(&mut cfg).is_err());
        cfg.pairs[0].2 = 100;
        cfg.router = cfg.factory.clone();
        assert!(validate(&mut cfg).is_err());
    }
    #[test]
    fn head_pins_canonical_hash_and_rejects_wrong_network_or_stale_block() {
        let hash = format!("0x{}", "ab".repeat(32));
        let mut rows = [
            json!("0x1"),
            json!({"number":"0x16","hash":hash,"timestamp":"0x64","baseFeePerGas":"0x3b9aca00"}),
            json!("0xbebc200"),
        ];
        let head = checked_head(&rows, 1, 100_000).unwrap();
        assert_eq!(head.pin, json!({"blockHash":hash,"requireCanonical":true}));
        assert_eq!(head.block, 22);
        assert_eq!(head.block_time, 100_000);
        assert_eq!(head.base_wei, 1_000_000_000);
        assert_eq!(head.tip_wei, 200_000_000);
        assert!(checked_head(&rows, 10, 100_000).is_err());
        assert!(checked_head(&rows, 1, 130_001).is_err());
        assert!(checked_head(&rows, 1, 94_999).is_err());
        rows[1]["hash"] = json!("0x123");
        assert!(checked_head(&rows, 1, 100_000).is_err());
    }
    #[test]
    fn rpc_batch_reorders_and_fails_closed() {
        let out = unpack(
            json!([{"id":1,"result":"second"},{"id":0,"result":"first"}]),
            2,
        )
        .unwrap();
        assert_eq!(out[0], "first");
        assert!(unpack(json!([{"id":0,"result":1},{"id":0,"result":2}]), 2).is_err());
        assert!(unpack(json!([{"id":0,"error":{"code":-32000}}]), 1).is_err());
        assert!(unpack(json!([]), 1).is_err());
    }
    #[test]
    fn signed_ticks_and_liquidity_have_canonical_padding() {
        assert_eq!(signed_arg(-1), "f".repeat(64));
        for n in [-887272, -1, 0, 1, 887272] {
            let data = json!(format!("0x{}{}", signed_arg(1), signed_arg(n)));
            assert_eq!(signed(&data, 1).unwrap(), i128::from(n));
        }
        let malformed = json!(format!("0x{}{}", "0".repeat(32), "f".repeat(32)));
        assert!(signed(&malformed, 0).is_err());
        assert!(addr(&json!(format!("0x{}", "0".repeat(64)))).is_err());
    }
    #[test]
    fn negative_bitmap_words_floor_and_endpoints_keep_liquidity() {
        let mut ticks = vec![
            Tick {
                index: -5120,
                net: 50,
            },
            Tick { index: 0, net: -50 },
        ];
        add_bounds(&mut ticks, -1, 10);
        assert_eq!(ticks.len(), 3);
        assert_eq!(ticks[0].net, 50);
        assert_eq!(ticks[2].index, 2550);
        let mut ticks = vec![];
        add_bounds(&mut ticks, -887200, 200);
        assert_eq!(ticks[0].index, -887272);
    }
    #[test]
    fn native_price_uses_integer_micro_gbp_and_checks_age() {
        let mut v = json!({"gbp":"2500.123451","timestamp":"1970-01-01T00:01:00Z"});
        assert_eq!(rate(&v, 60000).unwrap(), (2_500_123_451, 60_000));
        assert!(rate(&v, 120001).is_err());
        assert!(rate(&v, 0).is_err());
        v["gbp"] = json!(2450.25);
        assert_eq!(rate(&v, 60000).unwrap(), (2_450_250_000, 60_000));
        v["gbp"] = json!("0.0000005");
        assert!(rate(&v, 60000).is_err());
    }
}
