// JSON encoding and display conversions live outside the allocation-free evaluator.
use crate::{
    graph::*,
    live::{PUBLIC_CONFIG, PUBLIC_RPC, PublicFeed, PublicUpdate, Snapshot},
    paper::{HOMES, Paper},
};
use ruint::aliases::U256;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    sync::Arc,
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use tokio::sync::watch;

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn pence(value: &Value) -> Option<u64> {
    let s = if let Some(s) = value.as_str() {
        s.to_owned()
    } else {
        value.as_number()?.to_string()
    };
    let (pounds, fraction) = s.split_once('.').unwrap_or((&s, ""));
    if pounds.is_empty()
        || fraction.len() > 2
        || !s.bytes().all(|b| b.is_ascii_digit() || b == b'.')
    {
        return None;
    }
    let cents = format!("{fraction:0<2}").parse::<u64>().ok()?;
    let n = pounds
        .parse::<u64>()
        .ok()?
        .checked_mul(100)?
        .checked_add(cents)?;
    (1..=100_000_000).contains(&n).then_some(n)
}
fn units(n: U256, d: u8) -> f64 {
    f64::from(n) / 10f64.powi(i32::from(d))
}
fn difference(a: U256, b: U256, d: u8) -> f64 {
    let mag = units(a.abs_diff(b), d);
    if a < b { -mag } else { mag }
}
fn encode(b: &Book, q: Evaluation, now: u64, peg: Option<f64>) -> Value {
    let d = b.decimals();
    let r = &b.routes[q.route];
    let raw = q.amounts[0];
    let out = q.amounts[r.len];
    let gross = difference(out, raw, d) / units(raw, d) * 100.;
    let net = difference(out, raw + q.gas, d);
    let legs: Vec<_> = r
        .steps()
        .iter()
        .enumerate()
        .map(|(i, e)| {
            let p = &b.pools[e.pool as usize];
            let a = &b.tokens[e.from as usize];
            let c = &b.tokens[e.to as usize];
            let amount = q.amounts[i];
            let output = q.amounts[i + 1];
            let spot = p.spot(p.a == e.from);
            let after_fee = f64::from(amount) * spot * (1. - f64::from(p.fee_bps) / 10000.);
            json!({
                "id": p.address, "venue": p.venue, "fee": u32::from(p.fee_bps) * 100,
                "from": a.symbol, "to": c.symbol,
                "amount": units(amount, a.decimals), "output": units(output, c.decimals),
                "rawAmount": amount.to_string(), "rawOutput": output.to_string(),
                "impact": ((1. - f64::from(output) / after_fee) * 100.).max(0.)
            })
        })
        .collect();
    json!({
        "id": q.route.to_string(), "legs": legs, "input": units(raw, d), "out": units(out, d),
        "gross": gross, "net": net, "gas": units(q.gas, d), "at": b.at,
        "profitable": q.profitable(b.at, now), "peg": peg, "block": b.block.map(|n| n.to_string()),
        "rawIn": raw.to_string(), "rawOut": out.to_string(), "gasRaw": q.gas.to_string(),
        "baseWei": b.gas.base_wei.to_string(), "tipWei": b.gas.tip_wei.to_string(),
        "nativeGbpMicro": b.gas.native_gbp_micro.to_string()
    })
}
fn peg(b: &Book, public: bool) -> Option<f64> {
    // Both public pools use the same two assets and decimals. Prefer the
    // deeper active tier over a stale spot in a pool with zero liquidity.
    let primary = if public {
        b.pools
            .iter()
            .filter_map(|pool| match &pool.model {
                Model::V3 { state, .. } if state.liquidity > 0 => Some((state.liquidity, pool)),
                _ => None,
            })
            .max_by_key(|(depth, _)| *depth)
            .map(|(_, pool)| pool)?
    } else {
        return b.pools.iter().find_map(|p| usdc_spot(b, p));
    };
    usdc_spot(b, primary)
}

fn usdc_spot(b: &Book, p: &Pool) -> Option<f64> {
    let other = if p.a == b.home {
        p.b
    } else if p.b == b.home {
        p.a
    } else {
        return None;
    };
    let usd = &b.tokens[other as usize];
    (usd.symbol == "USDC").then(|| {
        p.spot(p.a == b.home) * 10f64.powi(i32::from(b.decimals()) - i32::from(usd.decimals))
    })
}

#[derive(Deserialize)]
#[serde(tag = "kind")]
enum Command {
    #[serde(rename = "trade_size_gbp")]
    Size {
        trade_size_gbp: Value,
        #[serde(default)]
        seq: u64,
        home: Option<String>,
        #[serde(default)]
        live: bool,
        #[serde(default)]
        public: bool,
    },
    #[serde(rename = "fill")]
    Fill {
        seq: u64,
        id: String,
        #[serde(rename = "rawOut")]
        raw_out: String,
        bps: u16,
        at: u64,
    },
}
pub type Updates = watch::Receiver<Option<Arc<Snapshot>>>;

/// Keeps the network feed selection in one place. Read the latest watch
/// value on every size change as well as on timer ticks, so an RPC failure
/// cannot leak a cached quote between a poll and the next tick.
pub struct MarketStream {
    session: Session,
    live: Updates,
    public: Option<PublicFeed>,
    subscription: Option<watch::Receiver<PublicUpdate>>,
}
impl MarketStream {
    pub fn new(info: Value, live: Updates, public: Option<PublicFeed>, now: u64) -> Self {
        Self {
            session: Session::new(info, now),
            live,
            public,
            subscription: None,
        }
    }
    pub fn hello(&self) -> Value {
        let mut hello = self.session.hello();
        hello["public"] = Value::Bool(self.public.is_some());
        hello
    }
    pub fn handle(&mut self, text: &str, now: u64) -> Value {
        if let Some(response) = self.session.apply_command(text, now) {
            return response;
        }
        if !self.session.needs_public() {
            self.subscription = None;
        } else if self.subscription.is_none() {
            self.subscription = self.public.as_ref().map(|feed| feed.subscribe());
        }
        if self.session.needs_public() || self.session.needs_live() {
            self.tick(now)
        } else {
            self.session.publish(now)
        }
    }
    pub fn tick(&mut self, now: u64) -> Value {
        let update = if self.session.needs_public() {
            self.subscription
                .as_ref()
                .ok_or_else(|| "Public market unavailable".to_owned())
                .and_then(|rx| rx.borrow().clone())
        } else if self.session.needs_live() {
            self.live
                .borrow()
                .clone()
                .ok_or_else(|| "Live snapshot unavailable".to_owned())
        } else {
            return self.session.tick(now);
        };
        match update.and_then(|s| self.session.install(&s)) {
            Ok(()) => self.session.tick(now),
            Err(reason) => self.session.invalidate_market(&reason),
        }
    }
}

pub struct Session {
    paper: [Paper; 3],
    home: usize,
    cents: u64,
    seq: u64,
    is_live: bool,
    is_public: bool,
    block_time: u64,
    eth_at: u64,
    info: Value,
    live: Option<Book>,
    scratch: Vec<Evaluation>,
}
impl Session {
    pub fn new(info: Value, now: u64) -> Self {
        let paper = HOMES.map(|h| Paper::new(h, now));
        let scratch = vec![Evaluation::default(); paper[0].book.routes.len()];
        Self {
            paper,
            home: 0,
            cents: 100000,
            seq: 0,
            is_live: false,
            is_public: false,
            block_time: 0,
            eth_at: 0,
            info,
            live: None,
            scratch,
        }
    }
    pub fn hello(&self) -> Value {
        json!({"kind":"hello","live":self.info,"cadenceMs":crate::CADENCE_MS})
    }
    pub fn needs_live(&self) -> bool {
        self.is_live
    }
    pub fn needs_public(&self) -> bool {
        self.is_public
    }
    fn invalidate_market(&mut self, msg: &str) -> Value {
        self.live = None;
        self.fault(msg)
    }
    pub fn fault(&self, msg: &str) -> Value {
        json!({"kind":"fault","seq":self.seq,"public":self.is_public,"error":msg})
    }
    pub fn install(&mut self, s: &Snapshot) -> Result<(), String> {
        if let Some(b) = &mut self.live {
            if b.at == s.at {
                return Ok(());
            }
            if s.pools.len() != b.pools.len()
                || s.pools
                    .iter()
                    .zip(&b.pools)
                    .any(|(src, p)| src.id != p.address)
            {
                return Err("Pool identity changed".into());
            }
            for (src, p) in s.pools.iter().zip(&mut b.pools) {
                p.model = Model::V3 {
                    state: src.state,
                    ticks: src.ticks.clone(),
                };
            }
            b.gas = gas(s);
            b.at = s.at;
            b.block = Some(s.block);
            self.block_time = s.block_time;
            self.eth_at = s.eth_at;
            return Ok(());
        }
        let public_info: Value;
        let info = if self.is_public {
            public_info =
                serde_json::from_str(PUBLIC_CONFIG).map_err(|_| "invalid public tokens")?;
            &public_info
        } else {
            &self.info
        };
        let mut tokens = Vec::new();
        for (symbol, t) in info["tokens"].as_object().ok_or("missing tokens")? {
            tokens.push(Token {
                symbol: symbol.clone(),
                decimals: t["decimals"]
                    .as_u64()
                    .ok_or("decimals")?
                    .try_into()
                    .map_err(|_| "precision")?,
            })
        }
        let index = |symbol: &str| {
            tokens
                .iter()
                .position(|t| t.symbol == symbol)
                .map(|i| i as u16)
                .ok_or("unknown token")
        };
        let home = index(info["home"].as_str().ok_or("home")?)?;
        let mut pools = Vec::new();
        for p in &s.pools {
            pools.push(Pool {
                address: p.id.clone(),
                venue: "Uniswap v3",
                a: index(&p.a)?,
                b: index(&p.b)?,
                fee_bps: p.fee_bps,
                model: Model::V3 {
                    state: p.state,
                    ticks: p.ticks.clone(),
                },
            })
        }
        let b = Book::new(tokens, pools, home, gas(s), s.at, Some(s.block))?;
        self.scratch.resize(
            self.scratch.len().max(b.routes.len()),
            Evaluation::default(),
        );
        self.live = Some(b);
        self.block_time = s.block_time;
        self.eth_at = s.eth_at;
        Ok(())
    }
    pub fn tick(&mut self, now: u64) -> Value {
        if !self.is_live && !self.is_public {
            for p in &mut self.paper {
                p.advance(now)
            }
        }
        self.publish(now)
    }
    pub fn publish(&mut self, now: u64) -> Value {
        let b = if self.is_live || self.is_public {
            let Some(b) = &self.live else {
                return self.fault("Waiting for a verified pool snapshot");
            };
            b
        } else {
            &self.paper[self.home].book
        };
        if self.is_public
            && (now.saturating_sub(b.at) > 5000
                || b.at > now.saturating_add(1000)
                || now.saturating_sub(self.block_time) > 30_000
                || now.saturating_sub(self.eth_at) > 60_000)
        {
            return self.invalidate_market("Ethereum snapshot or ETH/GBP price expired");
        }
        let input = U256::from(self.cents) * scale(b.decimals() - 2);
        let start = Instant::now();
        let results = b.rank(input, &mut self.scratch);
        let micros = start.elapsed().as_nanos() as f64 / 1000.;
        let spot = peg(b, self.is_public);
        let quotes: Vec<_> = results
            .iter()
            .take(100)
            .map(|&q| encode(b, q, now, spot))
            .collect();
        let mut packet = json!({"kind":"quotes","seq":self.seq,"eval_us":micros,"total":b.routes.len(),"priced":results.len(),"quotes":quotes});
        if self.is_public {
            let note = if results.is_empty() {
                "No complete route at this size within the verified liquidity range."
            } else {
                "Uniswap v3 on Ethereum. Gas estimated using Coinbase ETH/GBP."
            };
            packet["public"] = json!(true);
            packet["at"] = json!(b.at);
            packet["block"] = json!(b.block.map(|n| n.to_string()));
            packet["blockTime"] = json!(self.block_time);
            packet["peg"] = json!(spot);
            packet["baseGwei"] = json!(b.gas.base_wei as f64 / 1e9);
            packet["tipGwei"] = json!(b.gas.tip_wei as f64 / 1e9);
            packet["ethGBP"] = json!(b.gas.native_gbp_micro as f64 / 1e6);
            packet["ethAt"] = json!(self.eth_at);
            packet["ethSource"] = json!("Coinbase");
            packet["poolCount"] = json!(b.pools.len());
            packet["routeCount"] = json!(b.routes.len());
            packet["rpc"] = json!(PUBLIC_RPC.trim_start_matches("https://"));
            packet["note"] = json!(note);
        }
        packet
    }
    pub fn handle(&mut self, text: &str, now: u64) -> Value {
        self.apply_command(text, now)
            .unwrap_or_else(|| self.publish(now))
    }
    // None means the size or market changed and needs a fresh publication.
    fn apply_command(&mut self, text: &str, now: u64) -> Option<Value> {
        match self.command(text, now) {
            Ok(v) => v,
            Err(msg) => Some(json!({"kind":"error","seq":self.seq,"error":msg})),
        }
    }
    fn command(&mut self, text: &str, now: u64) -> Result<Option<Value>, &'static str> {
        let cmd: Command = serde_json::from_str(text).map_err(|_| "Invalid message")?;
        match cmd {
            Command::Size {
                seq,
                home,
                trade_size_gbp,
                live,
                public,
            } => {
                let cents = pence(&trade_size_gbp).ok_or("Invalid size")?;
                let h = home
                    .as_deref()
                    .unwrap_or(if public { "tGBP" } else { HOMES[self.home] });
                if public && (live || h != "tGBP") {
                    return Err("Public quotes require read-only tGBP mode");
                }
                let index = HOMES
                    .iter()
                    .position(|&s| s == h)
                    .ok_or("Invalid home token")?;
                if live && self.info["home"].as_str() != Some(h) {
                    return Err("Live market unavailable");
                }
                self.cents = cents;
                self.seq = seq;
                self.home = index;
                if self.is_public != public {
                    self.live = None;
                }
                self.is_public = public;
                self.is_live = live;
                Ok(None)
            }
            Command::Fill {
                seq,
                id,
                raw_out,
                bps,
                at,
            } => {
                if self.is_live || self.is_public || seq != self.seq {
                    return Err("Invalid mode or ticket changed");
                }
                let p = &mut self.paper[self.home];
                let input = U256::from(self.cents) * scale(p.book.decimals() - 2);
                let index = id.parse::<usize>().map_err(|_| "Invalid route")?;
                let quoted = p.book.routes.get(index).ok_or("Unknown route")?;
                let cost = p
                    .book
                    .gas
                    .cost(quoted.len, p.book.decimals())
                    .ok_or("Invalid gas")?;
                let before = p.book.price(index, input, cost).ok_or("No liquidity")?;
                let receipt = encode(&p.book, before, now, peg(&p.book, false));
                p.fill(
                    index,
                    input,
                    raw_out.parse().map_err(|_| "Invalid output")?,
                    bps,
                    at,
                    now,
                )?;
                let mut message = self.publish(now);
                message["filled"] = receipt;
                Ok(Some(message))
            }
        }
    }
}
fn gas(s: &Snapshot) -> Gas {
    Gas {
        base_wei: s.base_wei,
        tip_wei: s.tip_wei,
        native_gbp_micro: s.native_gbp_micro,
    }
}
